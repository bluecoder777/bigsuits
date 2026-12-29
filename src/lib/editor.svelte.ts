import { download, exportPdf } from './export';
import { fileSize, pdfName } from './file-name';
import { moveTo, nudge, sameOrder } from './order';
import { CanvasBlocked } from './canvas';
import { isImage, openImage } from './image-view';
import { A4, pageSize, type ImagePaper } from './page-size';
import { Cancelled, openPdf, renderThumb, type PdfDoc, type Thumb } from './pdf-view';
import type { ImageSource, PageItem, PdfSource } from './types';

type Source = { name: string } & ((PdfSource & { doc: PdfDoc }) | ImageSource);

const plural = (n: number) => (n === 1 ? '1 page' : `${n} pages`);

// Not crypto.randomUUID: browsers leave it out when a page is served over plain HTTP.
let lastId = 0;
const newId = () => String(++lastId);

export class Editor {
  sources = $state.raw<Source[]>([]);
  pages = $state.raw<PageItem[]>([]);
  selected = $state.raw<ReadonlySet<string>>(new Set());
  imagePaper = $state<ImagePaper>('image');
  compress = $state(false);
  /** How hard to compress, as a percentage, when compression is on. */
  compression = $state(50);
  busy = $state<string | null>(null);
  status = $state('');
  error = $state<string | null>(null);
  passwordFor = $state.raw<{ name: string; wrong: boolean; answer: (p: string | null) => void } | null>(null);

  #past = $state.raw<PageItem[][]>([]);
  #future = $state.raw<PageItem[][]>([]);
  #saved = $state.raw<PageItem[]>([]);
  #savedPaper = $state<ImagePaper>('image');
  #name = $state<string | null>(null);
  #thumbs = new Map<string, Promise<Thumb>>();

  canUndo = $derived(this.#past.length > 0);
  canRedo = $derived(this.#future.length > 0);
  hasImages = $derived(this.pages.some((p) => p.kind === 'image'));
  unsaved = $derived(
    !sameOrder(this.pages, this.#saved) || (this.hasImages && this.imagePaper !== this.#savedPaper),
  );

  sizeOf(page: PageItem) {
    return pageSize(page, this.imagePaper);
  }

  /** Opens PDFs and images and inserts their pages at `gap` (default: after the selection). */
  async addFiles(files: Iterable<File>, gap?: number) {
    if (this.busy) return;
    this.error = null;
    const isFirst = this.sources.length === 0;
    const added: PageItem[] = [];
    const problems: string[] = [];
    let blocked = false;
    // File pickers return files in an unhelpful order; "scan 2" should precede "scan 10".
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    for (const file of sorted) {
      this.busy = `Opening ${file.name}`;
      try {
        const id = newId();
        if (isImage(file)) {
          const { image, width, height, thumb } = await openImage(file);
          const page: PageItem = { kind: 'image', id: newId(), sourceId: id, width, height };
          this.#thumbs.set(page.id, Promise.resolve(thumb));
          this.sources = [...this.sources, { kind: 'image', id, name: file.name, ...image }];
          added.push(page);
          continue;
        }
        // Keep our own copy, so changes to the file on disk can't break saving.
        const blob = new Blob([await file.arrayBuffer()]);
        const { doc, password, sizes } = await openPdf(blob, (wrong) => this.#ask(file.name, wrong));
        this.sources = [...this.sources, { kind: 'pdf', id, name: file.name, file: blob, password, doc }];
        sizes.forEach((size, index) =>
          added.push({ kind: 'page', id: newId(), sourceId: id, index, ...size }),
        );
      } catch (e) {
        if (e instanceof Cancelled) continue;
        console.error(e);
        problems.push(file.name);
        blocked ||= e instanceof CanvasBlocked;
      }
    }

    this.busy = null;
    if (problems.length) {
      const hint = blocked
        ? "This browser's privacy protection blocks converting that image type. Allow canvas access for this site, or save the image as a JPEG or PNG first."
        : problems.some((name) => /\.(heic|heif|tiff?)$/i.test(name))
        ? 'This browser may not support that image type. Try saving it as a JPEG first.'
        : 'The file may be damaged, or not a PDF or image.';
      this.error = `Couldn't open ${problems.join(', ')}. ${hint}`;
    }
    if (added.length === 0) return;
    if (isFirst) {
      this.pages = added;
      this.#saved = this.sources.length === 1 && !this.hasImages ? added : [];
      this.status = `Opened ${plural(added.length)}`;
    } else {
      this.#insert(added, gap);
    }
  }

  addBlank(gap = this.#defaultGap()) {
    const { width, height } = this.#sizeNear(gap);
    this.#insert([{ kind: 'blank', id: newId(), width, height }], gap);
  }

  #sizeNear(gap: number) {
    const page = this.pages[gap - 1] ?? this.pages[gap];
    return page ? this.sizeOf(page) : A4;
  }

  deleteSelected() {
    const count = this.selected.size;
    if (!count) return;
    this.#commit(this.pages.filter((p) => !this.selected.has(p.id)));
    this.selected = new Set();
    this.status = `Deleted ${plural(count)}`;
  }

  moveSelected(gap: number) {
    this.#move(moveTo(this.pages, this.selected, gap));
  }

  nudgeSelected(by: -1 | 1) {
    this.#move(nudge(this.pages, this.selected, by));
  }

  undo() {
    this.#travel('Undone', this.#past, (rest) => {
      this.#future = [...this.#future, this.pages];
      this.#past = rest;
    });
  }

  redo() {
    this.#travel('Redone', this.#future, (rest) => {
      this.#past = [...this.#past, this.pages];
      this.#future = rest;
    });
  }

  /** The name to download as, without .pdf. */
  get fileName() {
    if (this.#name !== null) return this.#name;
    const [first] = this.sources;
    const base = first.name.replace(/\.[^.]+$/, '');
    return first.kind === 'pdf' ? `${base}-edited` : base;
  }
  set fileName(name: string) {
    this.#name = name.trim() || null;
  }

  async save() {
    if (this.busy || this.pages.length === 0) return;
    this.error = null;
    this.busy = 'Making your PDF';
    const { pages, imagePaper } = this;
    try {
      const sources = this.sources.map((s) => {
        if (s.kind === 'image') return s;
        const { doc: _, ...source } = s; // a live pdf.js document can't be sent to a worker
        return source;
      });
      const sized = pages.map((p) => ({ ...p, ...this.sizeOf(p) }));
      const compression = this.compress ? this.compression : undefined;
      const { pdf, saved } = await exportPdf({ sources, pages: sized, compression }, (done, total) => {
        this.busy = `Compressing picture ${done + 1} of ${total}`;
      });
      const name = pdfName(this.fileName, 'document');
      download(pdf, name);
      this.#saved = pages;
      this.#savedPaper = imagePaper;
      this.status = `Downloaded ${name}, ${fileSize(pdf.size)}`;
      if (compression) {
        this.status +=
          saved > (pdf.size + saved) * 0.02
            ? ` instead of ${fileSize(pdf.size + saved)}`
            : '. There was little to compress';
      }
    } catch (e) {
      console.error(e);
      this.error = `Couldn't make the PDF. ${e instanceof Error ? e.message : ''}`;
    } finally {
      this.busy = null;
    }
  }

  close() {
    for (const source of this.sources) {
      if (source.kind === 'pdf') void source.doc.loadingTask.destroy();
    }
    for (const thumb of this.#thumbs.values()) {
      thumb.then((t) => typeof t === 'string' && URL.revokeObjectURL(t), () => {});
    }
    this.#thumbs.clear();
    this.sources = [];
    this.pages = this.#saved = [];
    this.selected = new Set();
    this.#past = this.#future = [];
    this.#name = null;
    this.error = null;
    this.status = '';
  }

  thumb(page: PageItem): Promise<Thumb> | null {
    const cached = this.#thumbs.get(page.id);
    if (cached) return cached;
    if (page.kind !== 'page') return null; // images get theirs when opened
    const source = this.sources.find((s) => s.id === page.sourceId);
    if (source?.kind !== 'pdf') return null;
    const thumb = renderThumb(source.doc, page.index);
    this.#thumbs.set(page.id, thumb);
    return thumb;
  }

  #ask(name: string, wrong: boolean) {
    return new Promise<string | null>((resolve) => {
      this.passwordFor = {
        name,
        wrong,
        answer: (p) => {
          this.passwordFor = null;
          resolve(p);
        },
      };
    });
  }

  #defaultGap() {
    return this.pages.findLastIndex((p) => this.selected.has(p.id)) + 1 || this.pages.length;
  }

  #insert(items: PageItem[], gap = this.#defaultGap()) {
    this.#commit(this.pages.toSpliced(gap, 0, ...items));
    this.selected = new Set(items.map((p) => p.id));
    this.status = `Added ${plural(items.length)}`;
  }

  #move(next: PageItem[]) {
    if (sameOrder(next, this.pages)) return;
    this.#commit(next);
    this.status = `Moved ${plural(this.selected.size)}`;
  }

  #commit(next: PageItem[]) {
    this.#past = [...this.#past, this.pages];
    this.#future = [];
    this.pages = next;
  }

  #travel(status: string, stack: PageItem[][], update: (rest: PageItem[][]) => void) {
    const target = stack.at(-1);
    if (!target || this.busy) return;
    update(stack.slice(0, -1));
    this.pages = target;
    this.selected = new Set(target.filter((p) => this.selected.has(p.id)).map((p) => p.id));
    this.status = status;
  }
}
