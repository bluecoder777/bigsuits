import { buildPdf } from './build-pdf';
import { compressImages } from './compress';
import { loadJpegCodec } from './jpeg-codec';
import type { PageItem, SourceFile } from './types';

export interface ExportRequest {
  sources: SourceFile[];
  pages: PageItem[];
  /** How hard to compress, from 1 to 100. Left out to keep everything as it is. */
  compression?: number;
}
export interface ExportResult {
  pdf: Blob;
  /** Bytes saved by compressing. */
  saved: number;
}
export type ExportResponse = ExportResult | { done: number; total: number } | { error: string };

const reply = (message: ExportResponse) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<ExportRequest>) => {
  const { sources, pages, compression } = data;
  try {
    let saved = 0;
    const bytes = await buildPdf(
      sources,
      pages,
      compression
        ? async (context, placed) => {
            const codec = await loadJpegCodec();
            saved = await compressImages(context, placed, compression, codec, (done, total) =>
              reply({ done, total }),
            );
          }
        : undefined,
    );
    reply({ pdf: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), saved });
  } catch (e) {
    reply({ error: e instanceof Error ? e.message : String(e) });
  }
};
