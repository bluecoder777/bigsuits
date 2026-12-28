interface PageBase {
  id: string;
  /** Size as displayed, in PDF points. */
  width: number;
  height: number;
}

export interface SourcePage extends PageBase {
  kind: 'page';
  sourceId: string;
  /** Zero-based page index in the source PDF. */
  index: number;
}

export interface ImagePage extends PageBase {
  kind: 'image';
  sourceId: string;
}

export interface BlankPage extends PageBase {
  kind: 'blank';
}

export type PageItem = SourcePage | ImagePage | BlankPage;

/** What the exporter needs to know about an opened PDF. */
export interface PdfSource {
  kind: 'pdf';
  id: string;
  file: Blob;
  password?: string;
}

/** An image, already converted to a format that PDFs can hold. */
export interface ImageSource {
  kind: 'image';
  id: string;
  file: Blob;
  format: 'jpeg' | 'png';
  /** Clockwise turn needed to show the stored pixels upright. */
  rotate: 0 | 90 | 180 | 270;
}

export type SourceFile = PdfSource | ImageSource;
