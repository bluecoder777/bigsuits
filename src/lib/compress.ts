import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  PDFHexString,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';

/** Pixels as RGBA, whatever the image's real colours. */
export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface JpegCodec {
  decode(jpeg: Uint8Array): Promise<Pixels>;
  encode(pixels: Pixels, quality: number, gray: boolean): Promise<Uint8Array>;
}

const N = (name: string) => PDFName.of(name);

/** What a compression percentage means: lower JPEG quality and fewer pixels per inch. */
export function settingsFor(percent: number) {
  const t = Math.min(100, Math.max(0, percent)) / 100;
  return { quality: Math.round(90 - 60 * t), dpi: Math.round(300 * (72 / 300) ** t) };
}

/**
 * Shrinks the pictures in a PDF. Text and line art are left alone, so they stay
 * sharp. A picture is only replaced when that saves space, and anything that
 * can't be re-encoded faithfully (print colours, fax scans) is kept as it is.
 * Returns the number of bytes saved.
 */
export async function compressImages(
  context: PDFContext,
  pages: { ref: PDFRef; width: number; height: number }[],
  percent: number,
  codec: JpegCodec,
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  const { quality, dpi } = settingsFor(percent);
  const { images, softMasks, untouchable } = findImages(context);
  const inches = shownInches(context, pages);
  const widest = Math.max(...pages.map((p) => Math.max(p.width, p.height))) / 72;

  let saved = 0;
  let done = 0;
  for (const [ref, image] of images) {
    onProgress?.(done++, images.length);
    if (untouchable.has(image)) continue;
    const maxSide = Math.ceil((inches.get(ref) ?? widest) * dpi);
    try {
      const smaller = softMasks.has(image)
        ? shrinkMask(context, image, maxSide)
        : await shrinkImage(context, image, maxSide, quality, codec);
      const gain = smaller ? image.contents.length - smaller.contents.length : 0;
      // A few percent isn't worth another round of quality loss.
      if (!smaller || gain < image.contents.length * 0.05) continue;
      context.assign(ref, smaller);
      saved += gain;
    } catch (e) {
      console.warn('Left an image uncompressed.', e);
    }
  }
  return saved + deflateStreams(context);
}

function findImages(context: PDFContext) {
  const images: [PDFRef, PDFRawStream][] = [];
  const softMasks = new Set<PDFObject>();
  const untouchable = new Set<PDFObject>();
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || object.dict.lookup(N('Subtype')) !== N('Image')) continue;
    images.push([ref, object]);
    const mask = object.dict.lookup(N('SMask'));
    if (!(mask instanceof PDFStream)) continue;
    softMasks.add(mask);
    // Colours blended with a matte need the mask to match them pixel for pixel.
    if (mask.dict.has(N('Matte'))) untouchable.add(object).add(mask);
  }
  return { images, softMasks, untouchable };
}

/** The longest side of the largest page each image is on, which bounds how big it is shown. */
function shownInches(context: PDFContext, pages: { ref: PDFRef; width: number; height: number }[]) {
  const inches = new Map<PDFRef, number>();
  for (const { ref, width, height } of pages) {
    const size = Math.max(width, height) / 72;
    const seen = new Set<PDFObject>();
    const visit = (holder: PDFDict) => {
      const resources = holder.lookup(N('Resources'));
      const objects = resources instanceof PDFDict ? resources.lookup(N('XObject')) : undefined;
      if (!(objects instanceof PDFDict)) return;
      for (const value of objects.values()) {
        const object = context.lookup(value);
        if (!(object instanceof PDFStream) || seen.has(object)) continue;
        seen.add(object);
        for (const r of [value, object.dict.get(N('SMask'))]) {
          if (r instanceof PDFRef) inches.set(r, Math.max(size, inches.get(r) ?? 0));
        }
        visit(object.dict);
      }
    };
    const page = context.lookup(ref);
    if (page instanceof PDFDict) visit(page);
  }
  return inches;
}

async function shrinkImage(
  context: PDFContext,
  image: PDFRawStream,
  maxSide: number,
  quality: number,
  codec: JpegCodec,
): Promise<PDFRawStream | undefined> {
  const { dict } = image;
  if (dict.lookup(N('ImageMask'))?.toString() === 'true') return;
  if (dict.lookup(N('Mask')) instanceof PDFArray) return; // picks out exact colours, which JPEG shifts
  const space = readColorSpace(context, dict.get(N('ColorSpace')));
  if (!space || !plainDecode(dict, space)) return;

  const filters = filtersOf(dict);
  let pixels: Pixels;
  if (filters.at(-1) === 'DCTDecode') {
    const jpeg = decodeUpTo(context, image, filters.length - 1);
    if (space.palette || jpegChannels(jpeg) !== space.channels) return;
    pixels = await codec.decode(jpeg);
  } else {
    const raw = rawSamples(context, image, filters, space.palette ? 1 : space.channels);
    if (!raw) return;
    pixels = toPixels(raw, space);
  }

  const small = shrink(pixels, maxSide);
  const jpeg = await codec.encode(small, quality, space.channels === 1);
  const out = copyDict(dict, small);
  out.set(N('ColorSpace'), space.base);
  out.set(N('Filter'), N('DCTDecode'));
  return PDFRawStream.of(out, jpeg);
}

/** Transparency is only scaled down. JPEG would leave a halo around cut-outs. */
function shrinkMask(context: PDFContext, mask: PDFRawStream, maxSide: number): PDFRawStream | undefined {
  const { dict } = mask;
  const space = readColorSpace(context, dict.get(N('ColorSpace')));
  if (!space || space.palette || space.channels !== 1 || !plainDecode(dict, space)) return;
  const raw = rawSamples(context, mask, filtersOf(dict), 1);
  if (!raw) return;
  const small = shrink(toPixels(raw, space), maxSide);
  const gray = new Uint8Array(small.width * small.height);
  for (let i = 0; i < gray.length; i++) gray[i] = small.data[i * 4];
  const deflated = context.flateStream(gray);
  const out = copyDict(dict, small);
  out.set(N('Filter'), N('FlateDecode'));
  return PDFRawStream.of(out, deflated.contents);
}

function copyDict(dict: PDFDict, { width, height }: Pixels): PDFDict {
  const out = dict.clone();
  for (const key of ['DecodeParms', 'Decode', 'Length']) out.delete(N(key));
  out.set(N('Width'), PDFNumber.of(width));
  out.set(N('Height'), PDFNumber.of(height));
  out.set(N('BitsPerComponent'), PDFNumber.of(8));
  return out;
}

interface ColorSpace {
  /** The colour space for the re-encoded image: palettes are expanded. */
  base: PDFObject;
  channels: 1 | 3;
  palette?: Uint8Array;
}

function readColorSpace(context: PDFContext, object: PDFObject | undefined): ColorSpace | undefined {
  if (!object) return;
  const value = context.lookup(object);
  const of = (channels: number | undefined): ColorSpace | undefined =>
    channels === 1 || channels === 3 ? { base: object, channels } : undefined;

  if (value === N('DeviceGray')) return of(1);
  if (value === N('DeviceRGB')) return of(3);
  if (!(value instanceof PDFArray)) return;
  const kind = value.lookup(0);
  if (kind === N('CalGray') || kind === N('Separation')) return of(1);
  if (kind === N('CalRGB')) return of(3);
  if (kind === N('ICCBased')) {
    const profile = value.lookup(1);
    const channels = profile instanceof PDFStream ? profile.dict.lookup(N('N')) : undefined;
    return of(channels instanceof PDFNumber ? channels.asNumber() : undefined);
  }
  if (kind === N('Indexed')) {
    const base = readColorSpace(context, value.get(1));
    const table = value.lookup(3);
    if (!base || base.palette) return;
    if (table instanceof PDFString || table instanceof PDFHexString) return { ...base, palette: table.asBytes() };
    if (table instanceof PDFRawStream) return { ...base, palette: decodePDFRawStream(table).decode() };
  }
  return;
}

/** False if the image remaps its values, for example to show as a negative. */
function plainDecode(dict: PDFDict, space: ColorSpace): boolean {
  const decode = dict.lookup(N('Decode'));
  if (!(decode instanceof PDFArray)) return true;
  if (space.palette) return false;
  return decode.asArray().every((v, i) => v instanceof PDFNumber && v.asNumber() === i % 2);
}

function filtersOf(dict: PDFDict): string[] {
  const filter = dict.lookup(N('Filter'));
  if (filter instanceof PDFName) return [filter.decodeText()];
  if (filter instanceof PDFArray) return filter.asArray().map((_, i) => filter.lookup(i, PDFName).decodeText());
  return [];
}

function paramsOf(dict: PDFDict, index: number): PDFDict | undefined {
  let params = dict.lookup(N('DecodeParms'));
  if (params instanceof PDFArray) params = params.lookup(index);
  return params instanceof PDFDict ? params : undefined;
}

/** Undoes the first `count` filters, and any encryption. */
function decodeUpTo(context: PDFContext, image: PDFRawStream, count: number): Uint8Array {
  const names = filtersOf(image.dict).slice(0, count);
  const dict = context.obj({
    Filter: names,
    DecodeParms: names.map((_, i) => paramsOf(image.dict, i) ?? {}),
  }) as PDFDict;
  return decodePDFRawStream(PDFRawStream.of(dict, image.contents, image.transform)).decode();
}

interface Samples {
  bytes: Uint8Array;
  width: number;
  height: number;
}

const LOSSLESS = ['FlateDecode', 'LZWDecode', 'RunLengthDecode', 'ASCII85Decode', 'ASCIIHexDecode'];

function rawSamples(
  context: PDFContext,
  image: PDFRawStream,
  filters: string[],
  channels: number,
): Samples | undefined {
  const { dict } = image;
  const number = (from: PDFDict | undefined, key: string, otherwise: number) => {
    const value = from?.lookup(N(key));
    return value instanceof PDFNumber ? value.asNumber() : otherwise;
  };
  const width = number(dict, 'Width', 0);
  const height = number(dict, 'Height', 0);
  if (!width || !height || number(dict, 'BitsPerComponent', 0) !== 8) return;
  if (!filters.every((f) => LOSSLESS.includes(f))) return;

  const params = paramsOf(dict, filters.length - 1);
  const predictor = number(params, 'Predictor', 1);
  // Predictors elsewhere in the chain, or that disagree with the image, are too odd to trust.
  if (filters.slice(0, -1).some((_, i) => number(paramsOf(dict, i), 'Predictor', 1) !== 1)) return;
  if (predictor > 1) {
    const fits =
      number(params, 'Columns', 1) === width &&
      number(params, 'Colors', 1) === channels &&
      number(params, 'BitsPerComponent', 8) === 8;
    if (!fits) return;
  }

  let bytes = decodeUpTo(context, image, filters.length);
  if (predictor > 1) bytes = undoPredictor(bytes, predictor, width * channels, height, channels);
  return bytes.length >= width * height * channels ? { bytes, width, height } : undefined;
}

function undoPredictor(data: Uint8Array, predictor: number, stride: number, height: number, bpp: number) {
  const out = new Uint8Array(stride * height);
  if (predictor === 2) {
    out.set(data.subarray(0, out.length));
    for (let i = 0; i < out.length; i++) if (i % stride >= bpp) out[i] += out[i - bpp];
    return out;
  }
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1);
    const type = data[from];
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? out[row + x - bpp] : 0;
      const up = y ? out[row + x - stride] : 0;
      let guess = 0;
      if (type === 1) guess = left;
      else if (type === 2) guess = up;
      else if (type === 3) guess = (left + up) >> 1;
      else if (type === 4) {
        const corner = y && x >= bpp ? out[row + x - stride - bpp] : 0;
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[row + x] = data[from + 1 + x] + guess;
    }
  }
  return out;
}

function toPixels({ bytes, width, height }: Samples, { channels, palette }: ColorSpace): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  const from = palette ?? bytes;
  for (let i = 0; i < width * height; i++) {
    const at = (palette ? bytes[i] : i) * channels;
    data[i * 4] = from[at];
    data[i * 4 + 1] = from[channels === 3 ? at + 1 : at];
    data[i * 4 + 2] = from[channels === 3 ? at + 2 : at];
    data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

/** Scales down to fit `maxSide`, averaging every pixel that lands on each new one. */
export function shrink(source: Pixels, maxSide: number): Pixels {
  const scale = maxSide / Math.max(source.width, source.height);
  if (scale > 0.9) return source; // too close to be worth softening the picture
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const across = averageRows(source.data, source.width, source.height, width);
  // Turning the picture on its side lets the same pass do the other direction.
  const data = averageRows(across, source.height, width, height);
  return { data, width, height };
}

/** Resizes each row to `to` pixels. The result comes back transposed. */
function averageRows(data: Uint8ClampedArray, from: number, rows: number, to: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(to * rows * 4);
  const ratio = from / to;
  for (let x = 0; x < to; x++) {
    const start = x * ratio;
    const end = Math.min(from, start + ratio);
    const first = Math.floor(start);
    const last = Math.min(from, Math.ceil(end));
    for (let y = 0; y < rows; y++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = first; i < last; i++) {
        const weight = Math.min(end, i + 1) - Math.max(start, i);
        const at = (y * from + i) * 4;
        r += data[at] * weight;
        g += data[at + 1] * weight;
        b += data[at + 2] * weight;
      }
      const at = (x * rows + y) * 4;
      const total = end - start;
      out[at] = r / total;
      out[at + 1] = g / total;
      out[at + 2] = b / total;
      out[at + 3] = 255;
    }
  }
  return out;
}

/** Colour channels in a JPEG, from its frame header. */
function jpegChannels(jpeg: Uint8Array): number | undefined {
  for (let i = 2; i + 9 < jpeg.length && jpeg[i] === 0xff; ) {
    const marker = jpeg[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return jpeg[i + 9];
    i += 2 + jpeg[i + 2] * 256 + jpeg[i + 3];
  }
  return undefined;
}

/** Some PDFs store page content or fonts uncompressed. Packing them loses nothing. */
function deflateStreams(context: PDFContext): number {
  let saved = 0;
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || object.transform || object.dict.has(N('Filter'))) continue;
    if (object.dict.lookup(N('Type')) === N('Metadata')) continue; // meant to be readable by other tools
    const { contents } = context.flateStream(object.contents);
    const gain = object.contents.length - contents.length;
    if (gain < 100) continue;
    const dict = object.dict.clone();
    dict.delete(N('Length'));
    dict.set(N('Filter'), N('FlateDecode'));
    context.assign(ref, PDFRawStream.of(dict, contents));
    saved += gain;
  }
  return saved;
}
