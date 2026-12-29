import type { ExportRequest, ExportResponse, ExportResult } from './export.worker';
import workerUrl from './export.worker?worker&url';
import { guarded } from './worker-url';

let guardedUrl: string | undefined;

/** Builds the PDF in a worker so large files don't freeze the page. */
export function exportPdf(
  request: ExportRequest,
  onProgress: (done: number, total: number) => void,
): Promise<ExportResult> {
  const worker = new Worker((guardedUrl ??= guarded(workerUrl)), { type: 'module' });
  return new Promise<ExportResult>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<ExportResponse>) => {
      if ('pdf' in data) resolve(data);
      else if ('error' in data) reject(new Error(data.error));
      else onProgress(data.done, data.total);
    };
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
