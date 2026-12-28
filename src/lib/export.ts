import type { ExportRequest, ExportResponse } from './export.worker';

/** Builds the PDF in a worker so large files don't freeze the page. */
export function exportPdf(request: ExportRequest): Promise<Blob> {
  const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Blob>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<ExportResponse>) =>
      'pdf' in data ? resolve(data.pdf) : reject(new Error(data.error));
    worker.onerror = (e) => reject(new Error(e.message || 'The export stopped unexpectedly.'));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
