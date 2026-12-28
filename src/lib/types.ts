export interface SourcePage {
  kind: 'page';
  id: string;
  sourceId: string;
  /** Zero-based page index in the source PDF. */
  index: number;
  /** Size as displayed (page rotation applied), in PDF points. */
  width: number;
  height: number;
}

export interface BlankPage {
  kind: 'blank';
  id: string;
  width: number;
  height: number;
}

export type PageItem = SourcePage | BlankPage;

/** What the exporter needs to know about an opened PDF. */
export interface SourceFile {
  id: string;
  file: Blob;
  password?: string;
}
