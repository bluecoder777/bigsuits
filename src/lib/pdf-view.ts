// The legacy build: the standard one draws nothing in browsers without very new
// JavaScript features, such as Map.getOrInsertComputed (missing in Firefox 143).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { canReadCanvas } from './canvas';
import { guarded } from './worker-url';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = guarded(workerUrl);

const assets = new URL('./pdfjs/', document.baseURI).href;

export type PdfDoc = pdfjs.PDFDocumentProxy;

export class Cancelled extends Error {}

export interface Opened {
  doc: PdfDoc;
  password?: string;
  sizes: { width: number; height: number }[];
}

export async function openPdf(
  file: Blob,
  askPassword: (wrong: boolean) => Promise<string | null>,
): Promise<Opened> {
  let password: string | undefined;
  let cancelled = false;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: `${assets}cmaps/`,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
  });
  task.onPassword = async (submit: (p: string) => void, reason: number) => {
    const answer = await askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    if (answer === null) {
      cancelled = true;
      void task.destroy();
    } else {
      password = answer;
      submit(answer);
    }
  };

  try {
    const doc = await task.promise;
    const sizes = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { width, height } = page.getViewport({ scale: 1 });
      sizes.push({ width, height });
    }
    return { doc, password, sizes };
  } catch (e) {
    if (cancelled) throw new Cancelled();
    void task.destroy();
    throw e;
  }
}

const THUMB_SIZE = 210;
const MAX_ACTIVE = 3;
let active = 0;
const waiting: (() => void)[] = [];

export type Thumb = string | HTMLCanvasElement;

/**
 * Renders a page to a small image and returns its object URL, or the canvas
 * itself (which takes more memory) if the browser won't let us read it.
 */
export async function renderThumb(doc: PdfDoc, index: number): Promise<Thumb> {
  if (active >= MAX_ACTIVE) await new Promise<void>((next) => waiting.push(next));
  else active++;
  try {
    const page = await doc.getPage(index + 1);
    const base = page.getViewport({ scale: 1 });
    const density = Math.min(Math.max(devicePixelRatio, 1.5), 2);
    const scale = (THUMB_SIZE * density) / Math.max(base.width, base.height);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await page.render({ canvas, viewport }).promise;
    page.cleanup();
    if (!canReadCanvas()) return canvas;
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/webp', 0.9));
    if (!blob) throw new Error('Could not draw the page.');
    return URL.createObjectURL(blob);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
