import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFContext } from '@cantoo/pdf-lib';
import { beforeAll, expect, test } from 'vitest';
import { buildPdf } from '../src/lib/build-pdf';
import { compressImages, settingsFor, shrink, type JpegCodec, type Pixels } from '../src/lib/compress';
import { fileSize, pdfName } from '../src/lib/file-name';
import { mozjpeg } from '../src/lib/mozjpeg';
import type { SourceFile } from '../src/lib/types';

const N = PDFName.of;
const [W, H] = [1200, 800];
let codec: JpegCodec;

beforeAll(async () => {
  const wasm = (path: string) => WebAssembly.compile(readFileSync(`node_modules/@jsquash/jpeg/codec/${path}.wasm`));
  codec = await mozjpeg(await wasm('dec/mozjpeg_dec'), await wasm('enc/mozjpeg_enc'));
});

/** Something photo-like: smooth colour with fine grain, red on the left and blue on the right. */
function photo(channels: number) {
  const out = new Uint8Array(W * H * channels);
  let seed = 1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      seed = (seed * 16807) % 2147483647;
      const grain = (seed % 17) - 8;
      const rgb = [200 - (x / W) * 150, 60 + (y / H) * 80, 50 + (x / W) * 150];
      for (let c = 0; c < channels; c++) out[(y * W + x) * channels + c] = rgb[c % 3] + grain;
    }
  }
  return out;
}

type Extra = Record<string, unknown>;

/** Compresses a document holding one image, and returns that image before and after. */
async function run(data: Uint8Array, dict: (context: PDFContext) => Extra, percent = 50) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 400]);
  const { context } = doc;
  const image = PDFRawStream.of(
    context.obj({
      Type: 'XObject', Subtype: 'Image', Width: W, Height: H, BitsPerComponent: 8, Filter: 'FlateDecode',
      ...dict(context),
    } as never) as never,
    data,
  );
  const ref = context.register(image);
  page.node.set(N('Resources'), context.obj({ XObject: { Im: ref } }));
  const saved = await compressImages(context, [{ ref: page.ref, width: 600, height: 400 }], percent, codec);
  return { context, saved, before: image, after: context.lookup(ref) as PDFRawStream };
}

const at = ({ data, width }: Pixels, x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)];
const close = (a: number[], b: number[], by = 14) => a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(by));
const size = (s: PDFRawStream) => [s.dict.lookup(N('Width'), PDFNumber).asNumber(), s.dict.lookup(N('Height'), PDFNumber).asNumber()];

/** The picture must still be the right way round and the right colours. */
async function looksRight(image: PDFRawStream) {
  expect(image.dict.lookup(N('Filter'))).toBe(N('DCTDecode'));
  const pixels = await codec.decode(image.contents);
  expect([pixels.width, pixels.height]).toEqual(size(image));
  const { width: w, height: h } = pixels;
  close(at(pixels, 5, 5), [199, 61, 51]);
  close(at(pixels, w - 6, 5), [51, 61, 199]);
  close(at(pixels, 5, h - 6), [199, 139, 51]);
}

test('uncompressed photos become smaller JPEGs with the same colours', async () => {
  const { before, after, saved } = await run(deflateSync(photo(3)), () => ({ ColorSpace: 'DeviceRGB' }));
  await looksRight(after);
  expect(saved).toBe(before.contents.length - after.contents.length);
  expect(after.contents.length).toBeLessThan(before.contents.length / 10);
});

test('a higher percentage gives a smaller file', async () => {
  const sizes = [];
  for (const percent of [5, 35, 65, 100]) {
    sizes.push((await run(deflateSync(photo(3)), () => ({ ColorSpace: 'DeviceRGB' }), percent)).after.contents.length);
  }
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  expect(new Set(sizes).size).toBe(4);
  expect(settingsFor(100).dpi).toBe(72);
});

test('JPEGs are scaled down and re-encoded, but not when that would not help', async () => {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const rgb = photo(3);
  for (let i = 0; i < W * H; i++) data.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
  const jpeg = await codec.encode({ data, width: W, height: H }, 92, false);
  const first = await run(jpeg, () => ({ Filter: 'DCTDecode', ColorSpace: 'DeviceRGB' }), 80);
  await looksRight(first.after);
  expect(size(first.after)[0]).toBeLessThan(W);

  const again = await run(
    first.after.contents,
    () => ({ Filter: 'DCTDecode', ColorSpace: 'DeviceRGB', Width: size(first.after)[0], Height: size(first.after)[1] }),
    5,
  );
  expect(again.saved).toBe(0);
  expect(again.after).toBe(again.before);
});

test('PNG and TIFF predictors are undone', async () => {
  const raw = photo(3);
  const stride = W * 3;
  const png = new Uint8Array((stride + 1) * H);
  for (let y = 0; y < H; y++) {
    const type = y % 5;
    png[y * (stride + 1)] = type;
    for (let x = 0; x < stride; x++) {
      const get = (dx: number, dy: number) => (x - dx * 3 < 0 || y - dy < 0 ? 0 : raw[(y - dy) * stride + x - dx * 3]);
      const [a, b, c] = [get(1, 0), get(0, 1), get(1, 1)];
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      png[y * (stride + 1) + 1 + x] = raw[y * stride + x] - [0, a, b, (a + b) >> 1, paeth][type];
    }
  }
  const tiff = raw.map((v, i) => (i % stride >= 3 ? v - raw[i - 3] : v));
  for (const [data, Predictor] of [[png, 15], [tiff, 2]] as const) {
    const { after } = await run(deflateSync(data), () => ({
      ColorSpace: 'DeviceRGB',
      DecodeParms: { Predictor, Colors: 3, Columns: W },
    }));
    await looksRight(after);
    expect(after.dict.has(N('DecodeParms'))).toBe(false);
  }
});

test('palettes are expanded, and gray and ICC colours keep their colour space', async () => {
  const noise = photo(1);
  const palette = new Uint8Array(768).map((_, i) => [i / 3, 0, 255 - i / 3][i % 3]);
  const indexed = await run(deflateSync(noise), (c) => ({
    ColorSpace: ['Indexed', 'DeviceRGB', 255, c.register(c.stream(palette))],
  }));
  expect(indexed.after.dict.lookup(N('ColorSpace'))).toBe(N('DeviceRGB'));
  const pixels = await codec.decode(indexed.after.contents);
  close(at(pixels, 5, 5), [199, 0, 56], 20);

  const gray = await run(deflateSync(noise), (c) => ({ ColorSpace: ['ICCBased', c.register(c.stream('icc', { N: 1 }))] }));
  expect(gray.after.dict.lookup(N('Filter'))).toBe(N('DCTDecode'));
  expect(gray.after.dict.get(N('ColorSpace'))).toBe(gray.before.dict.get(N('ColorSpace')));
  close(at(await codec.decode(gray.after.contents), 5, 5), [199, 199, 199]);
});

test('transparency is kept, scaled without loss', async () => {
  const alpha = new Uint8Array(W * H).map((_, i) => (i % W < W / 2 ? 0 : 255));
  const { after } = await run(
    deflateSync(photo(3)),
    (c) => ({
      ColorSpace: 'DeviceRGB',
      SMask: c.register(
        c.stream(alpha, { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }),
      ),
    }),
    80,
  );
  await looksRight(after);
  const mask = after.dict.lookup(N('SMask')) as PDFRawStream;
  const [w] = size(mask);
  expect(w).toBe(size(after)[0]);
  const bytes = decodePDFRawStream(mask).decode();
  expect([bytes[2], bytes[w - 3]]).toEqual([0, 255]);
});

test('images JPEG would spoil are left alone', async () => {
  const cases: [Uint8Array, Extra][] = [
    [photo(4), { ColorSpace: 'DeviceCMYK' }],
    [photo(3), { ColorSpace: 'DeviceRGB', Mask: [0, 10, 0, 10, 0, 10] }],
    [photo(3), { ColorSpace: 'DeviceRGB', Decode: [1, 0, 1, 0, 1, 0] }],
    [photo(1), { ColorSpace: 'DeviceGray', BitsPerComponent: 1 }],
    [photo(1).fill(0), { ColorSpace: 'DeviceGray', Filter: 'CCITTFaxDecode' }],
  ];
  for (const [data, dict] of cases) {
    const { before, after, saved } = await run(deflateSync(data), () => dict);
    expect(after).toBe(before);
    expect(saved).toBe(0);
  }
});

test('a damaged JPEG is kept and does not stop the others', async () => {
  const broken = new Uint8Array(5000).fill(7);
  broken.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 3, 32, 4, 176, 3]);
  const { before, after } = await run(broken, () => ({ Filter: 'DCTDecode', ColorSpace: 'DeviceRGB' }));
  expect(after).toBe(before);
  await looksRight((await run(deflateSync(photo(3)), () => ({ ColorSpace: 'DeviceRGB' }))).after);
});

test('a password-protected PDF compresses, and its text survives', async () => {
  const doc = await PDFDocument.create();
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const rgb = photo(3);
  for (let i = 0; i < W * H; i++) data.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
  const image = await doc.embedJpg(await codec.encode({ data, width: W, height: H }, 92, false));
  const page = doc.addPage([600, 400]);
  page.drawImage(image, { width: 600, height: 400 });
  page.drawText('Still here');
  doc.encrypt({ userPassword: 'pw', ownerPassword: 'pw' });
  const file = new Blob([(await doc.save()) as Uint8Array<ArrayBuffer>]);
  const sources: SourceFile[] = [{ kind: 'pdf', id: 'a', file, password: 'pw' }];

  let saved = 0;
  const bytes = await buildPdf(
    sources,
    [{ kind: 'page', id: 'p', sourceId: 'a', index: 0, width: 600, height: 400 }],
    async (context, pages) => void (saved = await compressImages(context, pages, 60, codec)),
  );
  expect(saved).toBeGreaterThan(0);
  expect(bytes.length).toBeLessThan(file.size);
  const out = await PDFDocument.load(bytes);
  const found = out.context.enumerateIndirectObjects().map(([, o]) => o)
    .find((o) => o instanceof PDFRawStream && o.dict.lookup(N('Subtype')) === N('Image')) as PDFRawStream;
  await looksRight(found);
});

test('shrinking averages pixels and keeps the shape', () => {
  const data = new Uint8ClampedArray(4 * 2 * 4).map((_, i) => (i % 4 === 3 ? 255 : [0, 100, 200, 60][(i >> 2) % 4]));
  const small = shrink({ data, width: 4, height: 2 }, 2);
  expect([small.width, small.height]).toEqual([2, 1]);
  expect([...small.data]).toEqual([50, 50, 50, 255, 130, 130, 130, 255]);
});

test('file names are safe and end in .pdf once', () => {
  expect(pdfName('My report', 'x')).toBe('My report.pdf');
  expect(pdfName(' notes.PDF ', 'x')).toBe('notes.pdf');
  expect(pdfName('a/b:c?', 'x')).toBe('a-b-c-.pdf');
  expect(pdfName('v1.2', 'x')).toBe('v1.2.pdf');
  expect(pdfName('  ', 'fallback')).toBe('fallback.pdf');
  expect([fileSize(12), fileSize(45_600), fileSize(2_340_000)]).toEqual(['12 bytes', '46 KB', '2.3 MB']);
});
