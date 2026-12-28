import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  PDFString,
  degrees,
} from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, test } from 'vitest';
import { buildPdf } from '../src/lib/build-pdf';
import { cleanJpeg } from '../src/lib/jpeg';
import { pageSize } from '../src/lib/page-size';
import type { PageItem, SourceFile } from '../src/lib/types';

const N = PDFName.of;
type Setup = (doc: PDFDocument) => void | Promise<void>;

/** A PDF whose pages read "<prefix>1", "<prefix>2"... each with its own width. */
async function sample(prefix: string, count: number, setup?: Setup) {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= count; i++) {
    doc.addPage([200 + i, 300]).drawText(`${prefix}${i}`, { x: 20, y: 150 });
  }
  await setup?.(doc);
  return doc;
}

const toFile = async (doc: PDFDocument) =>
  new Blob([(await doc.save({ useObjectStreams: false })) as Uint8Array<ArrayBuffer>]);

const page = (sourceId: string, index: number): PageItem => ({
  kind: 'page', id: `${sourceId}${index}`, sourceId, index, width: 1, height: 1,
});
const blank = (width: number, height: number): PageItem => ({ kind: 'blank', id: 'blank', width, height });

async function read(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const texts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    texts.push(content.items.map((t) => ('str' in t ? t.str : '')).join(''));
  }
  return { doc, texts };
}

/** Everything in the file, with streams decompressed, as searchable text. */
async function everything(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const { decodePDFRawStream, PDFRawStream } = await import('@cantoo/pdf-lib');
  return doc.context
    .enumerateIndirectObjects()
    .map(([, o]) =>
      o instanceof PDFRawStream
        ? o.dict.toString() + Buffer.from(decodePDFRawStream(o).decode()).toString('latin1')
        : o.toString(),
    )
    .join('\n');
}
const hex = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
const hex16 = (s: string) => Buffer.from(s, 'utf16le').swap16().toString('hex').toUpperCase();

function addLink(doc: PDFDocument, from: number, dest: unknown) {
  const link = doc.context.register(
    doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: dest as never }),
  );
  doc.getPage(from).node.addAnnot(link);
}

test('deletes, reorders and inserts blank pages', async () => {
  const file = await toFile(await sample('A', 4));
  const out = await buildPdf([{ kind: 'pdf', id: 'a', file }], [page('a', 3), blank(400, 500), page('a', 0), page('a', 2)]);
  const { doc, texts } = await read(out);
  expect(texts).toEqual(['A4', '', 'A1', 'A3']);
  expect((await doc.getPage(2)).view).toEqual([0, 0, 400, 500]);
  expect((await doc.getPage(1)).view).toEqual([0, 0, 204, 300]);
});

test('combines pages from several PDFs', async () => {
  const a = await toFile(await sample('A', 2));
  const b = await toFile(await sample('B', 3));
  const out = await buildPdf(
    [{ kind: 'pdf', id: 'a', file: a }, { kind: 'pdf', id: 'b', file: b }],
    [page('b', 2), page('a', 1), page('b', 0), page('a', 0)],
  );
  expect((await read(out)).texts).toEqual(['B3', 'A2', 'B1', 'A1']);
});

test('works when every page of the first PDF was deleted', async () => {
  const a = await toFile(await sample('A', 2));
  const b = await toFile(await sample('B', 2));
  const sources: SourceFile[] = [{ kind: 'pdf', id: 'a', file: a }, { kind: 'pdf', id: 'b', file: b }];
  expect((await read(await buildPdf(sources, [page('b', 1)]))).texts).toEqual(['B2']);
  expect((await read(await buildPdf(sources, [blank(100, 100)]))).texts).toEqual(['']);
});

test('keeps rotation and inherited page settings', async () => {
  const doc = await sample('A', 2, (d) => {
    d.getPage(1).setRotation(degrees(90));
    const root = d.catalog.lookup(N('Pages'), PDFDict);
    root.set(N('MediaBox'), d.context.obj([0, 0, 111, 222]));
    d.getPage(0).node.delete(N('MediaBox'));
  });
  const { doc: out } = await read(
    await buildPdf([{ kind: 'pdf', id: 'a', file: await toFile(doc) }], [page('a', 1), page('a', 0)]),
  );
  expect((await out.getPage(1)).rotate).toBe(90);
  expect((await out.getPage(2)).view).toEqual([0, 0, 111, 222]);
});

test('deleted pages cannot be recovered from the saved file', async () => {
  const setup: Setup = (d) => {
    const [, second] = d.getPages();
    addLink(d, 0, [second.ref, 'Fit']);
    const field = d.getForm().createTextField('SecretField');
    field.setText('SecretValue');
    field.addToPage(second, { x: 10, y: 10 });
    const outlines = d.context.nextRef();
    const item = d.context.register(
      d.context.obj({ Title: PDFString.of('SecretHeading'), Parent: outlines, Dest: [second.ref, 'Fit'] }),
    );
    d.context.assign(outlines, d.context.obj({ First: item, Last: item, Count: 1 }));
    d.catalog.set(N('Outlines'), outlines);
    const root = d.context.nextRef();
    const tag = d.context.register(
      d.context.obj({ S: 'P', P: root, Pg: second.ref, K: 0, ActualText: PDFString.of('SecretTag') }),
    );
    d.context.assign(root, d.context.obj({ Type: 'StructTreeRoot', K: [tag], ParentTree: { Nums: [0, [tag]] } }));
    d.catalog.set(N('StructTreeRoot'), root);
  };
  const a = await toFile(await sample('Page', 3, setup));
  const b = await toFile(await sample('Other', 3, setup));

  const before = await everything(new Uint8Array(await a.arrayBuffer()));
  for (const s of [hex('Page2'), hex16('SecretField'), 'SecretHeading', 'SecretTag']) expect(before).toContain(s);

  const out = await buildPdf(
    [{ kind: 'pdf', id: 'a', file: a }, { kind: 'pdf', id: 'b', file: b }],
    [page('a', 0), page('a', 2), page('b', 2), page('b', 0)],
  );
  const after = await everything(out);
  expect(after).toContain(hex('Page1'));
  for (const s of [hex('Page2'), hex('Other2'), hex('SecretValue'), hex16('Secret'), 'Secret']) expect(after).not.toContain(s);
  expect((await read(out)).texts).toEqual(['Page1', 'Page3', 'Other3', 'Other1']);
});

test('links and bookmarks still point at the right page after a move', async () => {
  const make = (prefix: string) =>
    sample(prefix, 3, (d) => {
      addLink(d, 0, [d.getPage(2).ref, 'Fit']);
      addLink(d, 0, PDFString.of('chapter'));
      d.catalog.set(N('Names'), d.context.obj({
        Dests: { Names: [PDFString.of('chapter'), [d.getPage(1).ref, 'Fit']] },
      }));
      const outlines = d.context.nextRef();
      const refs = [0, 1, 2].map(() => d.context.nextRef());
      refs.forEach((ref, i) =>
        d.context.assign(ref, d.context.obj({
          Title: PDFString.of(`H${i + 1}`), Parent: outlines, Dest: [d.getPage(i).ref, 'Fit'],
          ...(i > 0 && { Prev: refs[i - 1] }), ...(i < 2 && { Next: refs[i + 1] }),
        })),
      );
      d.context.assign(outlines, d.context.obj({ First: refs[0], Last: refs[2], Count: 3 }));
      d.catalog.set(N('Outlines'), outlines);
    });
  const sources: SourceFile[] = [
    { kind: 'pdf', id: 'a', file: await toFile(await make('A')) },
    { kind: 'pdf', id: 'b', file: await toFile(await make('B')) },
  ];
  const out = await buildPdf(sources, [
    page('b', 2), page('b', 1), page('a', 2), page('b', 0), page('a', 0),
  ]);

  const { doc } = await read(out);
  expect((await doc.getOutline()).map((o) => o.title)).toEqual(['H1', 'H3']);

  const saved = await PDFDocument.load(out);
  const refs = saved.getPages().map((p) => p.ref);
  const targets = (i: number) =>
    saved.getPage(i).node.lookup(N('Annots'), PDFArray).asArray()
      .map((a) => saved.context.lookup(a, PDFDict).lookup(N('Dest'), PDFArray).get(0))
      .map((ref) => refs.indexOf(ref as PDFRef));
  expect(targets(4)).toEqual([2]); // A1 -> A3; its link to the deleted A2 is gone
  expect(targets(3)).toEqual([0, 1]); // B1 -> B3 and, by name, B2
});

test('copied pages do not pick up accessibility tags from the first PDF', async () => {
  const tagged: Setup = (d) => d.getPage(0).node.set(N('StructParents'), d.context.obj(0));
  const out = await buildPdf(
    [
      { kind: 'pdf', id: 'a', file: await toFile(await sample('A', 1, tagged)) },
      { kind: 'pdf', id: 'b', file: await toFile(await sample('B', 1, tagged)) },
    ],
    [page('a', 0), page('b', 0)],
  );
  const has = (await PDFDocument.load(out)).getPages().map((p) => p.node.has(N('StructParents')));
  expect(has).toEqual([true, false]);
});

test('opens encrypted PDFs and saves without encryption', async () => {
  const doc = await sample('A', 2);
  doc.encrypt({ userPassword: 'open me', ownerPassword: 'owner' });
  const restricted = await sample('B', 2);
  restricted.encrypt({ userPassword: '', ownerPassword: 'owner' });
  const out = await buildPdf(
    [
      { kind: 'pdf', id: 'a', file: await toFile(doc), password: 'open me' },
      { kind: 'pdf', id: 'b', file: await toFile(restricted) },
    ],
    [page('a', 1), page('b', 1)],
  );
  expect((await read(out)).texts).toEqual(['A2', 'B2']);
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
/** Just the headers of a 40x20 JPEG, with EXIF saying how to turn it. */
const jpeg = (orientation: number) =>
  new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe1, 0, 34, ...Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0', 'latin1'), orientation, 0, 0, 0, 0, 0, 0,
    0xff, 0xc0, 0, 17, 8, 0, 20, 0, 40, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0,
    0xff, 0xda, 1, 2, 3, 0xff, 0xd9,
  ]);
const image = (sourceId: string, width: number, height: number): PageItem => ({
  kind: 'image', id: `img-${sourceId}`, sourceId, width, height,
});

test('turns images into pages, alone and among PDF pages', async () => {
  const png: SourceFile = { kind: 'image', id: 'p', file: new Blob([PNG]), format: 'png', rotate: 0 };
  const alone = await read(await buildPdf([png], [image('p', 300, 100)]));
  expect((await alone.doc.getPage(1)).view).toEqual([0, 0, 300, 100]);

  const pdf: SourceFile = { kind: 'pdf', id: 'a', file: await toFile(await sample('A', 2)) };
  const out = await buildPdf([png, pdf], [page('a', 1), image('p', 300, 100), page('a', 0)]);
  expect((await read(out)).texts).toEqual(['A2', '', 'A1']);
  expect(await everything(out)).toContain('q 100.0000 0.0000 0.0000 100.0000 100.0000 0.0000 cm');
});

test('strips photo metadata and keeps sideways photos upright', async () => {
  const clean = cleanJpeg(jpeg(6));
  expect(clean.orientation).toBe(6);
  expect(Buffer.from(clean.bytes).toString('latin1')).not.toContain('Exif');
  expect(clean.bytes.length).toBe(jpeg(6).length - 36);

  const source: SourceFile = { kind: 'image', id: 'j', file: new Blob([clean.bytes as Uint8Array<ArrayBuffer>]), format: 'jpeg', rotate: 90 };
  const { doc } = await read(await buildPdf([source], [image('j', 20, 40)]));
  const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 });
  expect([width, height]).toEqual([20, 40]);
});

test('sizes image pages', () => {
  expect(pageSize(image('p', 300, 200), 'image')).toEqual({ width: 300, height: 200 });
  expect(pageSize(image('p', 3000, 1500), 'image').width).toBeCloseTo(841.89);
  expect(pageSize(image('p', 300, 200), 'a4')).toEqual({ width: 841.89, height: 595.28 });
  expect(pageSize(blank(300, 200), 'a4')).toEqual({ width: 300, height: 200 });
});
