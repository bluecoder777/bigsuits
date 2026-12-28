import type { PageItem } from './types';

export type ImagePaper = 'image' | 'a4' | 'letter';

export const A4 = { width: 595.28, height: 841.89 };
const LETTER = { width: 612, height: 792 };

/**
 * The size a page will have in the PDF. Pages holding an image follow the
 * chosen paper, turned to suit the image. Everything else keeps its own size.
 */
export function pageSize(page: PageItem, paper: ImagePaper): { width: number; height: number } {
  const { width, height } = page;
  if (page.kind !== 'image') return { width, height };
  if (paper === 'image') {
    // Large photos would make poster-sized pages, so cap them at A4's length.
    const scale = Math.min(1, A4.height / Math.max(width, height));
    return { width: width * scale, height: height * scale };
  }
  const sheet = paper === 'a4' ? A4 : LETTER;
  return width > height ? { width: sheet.height, height: sheet.width } : sheet;
}
