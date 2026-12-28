import { buildPdf } from './build-pdf';
import type { PageItem, SourceFile } from './types';

export interface ExportRequest {
  sources: SourceFile[];
  pages: PageItem[];
}
export type ExportResponse = { pdf: Blob } | { error: string };

const reply = (message: ExportResponse) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<ExportRequest>) => {
  try {
    const bytes = await buildPdf(data.sources, data.pages);
    reply({ pdf: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }) });
  } catch (e) {
    reply({ error: e instanceof Error ? e.message : String(e) });
  }
};
