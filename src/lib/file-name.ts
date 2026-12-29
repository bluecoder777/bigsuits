/** Turns what someone typed into a name every system can save, ending in .pdf once. */
export function pdfName(typed: string, fallback: string): string {
  const base = typed
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .trim()
    .replace(/(\.pdf)+$/i, '')
    .replace(/[. ]+$/, '');
  return `${base || fallback}.pdf`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
