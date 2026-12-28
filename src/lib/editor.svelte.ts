import { download, exportPdf } from './export';
import { moveTo, nudge, sameOrder } from './order';
import { Cancelled, openPdf, renderThumb, type PdfDoc } from './pdf-view';
import type { PageItem, SourceFile } from './types';

interface Source extends SourceFile {
  name: string;
  doc: PdfDoc;
}

const A4 = { width: 595.28, height: 841.89 };
const plural = (n: number) => (n === 1 ? '1 page' : `${n} pages`);

export class Editor {
  sources = $state.raw<Source[]>([]);
  pages = $state.raw<PageItem[]>([]);
  selected = $state.raw<ReadonlySet<string>>(new Set());
  busy = $state<string | null>(null);
  status = $state('');
  error = $state<string | null>(null);
  passwordFor = $state.raw<{ name: string; wrong: boolean; answer: (p: string | null) => void } | null>(null);

  #past = $state.raw<PageItem[][]>([]);
  #future = $state.raw<PageItem[][]>([]);
  #saved = $state.raw<PageItem[]>([]);
  #thumbs = new Map<string, Promise<string>>();

  canUndo = $derived(this.#past.length > 0);
  canRedo = $derived(this.#future.length > 0);
  unsaved = $derived(!sameOrder(this.pages, this.#saved));

  /** Opens PDFs and inserts all their pages at `gap` (default: after the selection). */
  async addFiles(files: Iterable<File>, gap?: number) {
    if (this.busy) return;
    this.error = null;
    const isFirst = this.sources.length === 0;
    const added: PageItem[] = [];
    const problems: string[] = [];

    for (const file of files) {
      this.busy = `Opening ${file.name}`;
      try {
        // Keep our own copy, so changes to the file on disk can't break saving.
        const blob = new Blob([await file.arrayBuffer()]);
        const { doc, password, sizes } = await openPdf(blob, (wrong) => this.#ask(file.name, wrong));
        const id = crypto.randomUUID();
        this.sources = [...this.sources, { id, name: file.name, file: blob, password, doc }];
        sizes.forEach((size, index) =>
          added.push({ kind: 'page', id: crypto.randomUUID(), sourceId: id, index, ...size }),
        );
      } catch (e) {
        if (e instanceof Cancelled) continue;
        console.error(e);
        problems.push(file.name);
      }
    }

    this.busy = null;
    if (problems.length) {
      this.error = `Couldn't open ${problems.join(', ')}. The file may be damaged or not a PDF.`;
    }
    if (added.length === 0) return;
    if (isFirst) {
      this.pages = added;
      this.#saved = this.sources.length === 1 ? added : [];
      this.status = `Opened ${plural(added.length)}`;
    } else {
      this.#insert(added, gap);
    }
  }

  addBlank(gap = this.#defaultGap()) {
    const { width, height } = this.pages[gap - 1] ?? this.pages[gap] ?? A4;
    this.#insert([{ kind: 'blank', id: crypto.randomUUID(), width, height }], gap);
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

  async save() {
    if (this.busy || this.pages.length === 0) return;
    this.error = null;
    this.busy = 'Making your PDF';
    const pages = this.pages;
    try {
      const sources = this.sources.map(({ id, file, password }) => ({ id, file, password }));
      const pdf = await exportPdf({ sources, pages });
      const name = this.sources[0].name.replace(/\.pdf$/i, '');
      download(pdf, `${name}-edited.pdf`);
      this.#saved = pages;
      this.status = `Downloaded ${name}-edited.pdf`;
    } catch (e) {
      console.error(e);
      this.error = `Couldn't make the PDF. ${e instanceof Error ? e.message : ''}`;
    } finally {
      this.busy = null;
    }
  }

  close() {
    for (const source of this.sources) void source.doc.loadingTask.destroy();
    for (const thumb of this.#thumbs.values()) thumb.then(URL.revokeObjectURL, () => {});
    this.#thumbs.clear();
    this.sources = [];
    this.pages = this.#saved = [];
    this.selected = new Set();
    this.#past = this.#future = [];
    this.error = null;
    this.status = '';
  }

  thumb(page: PageItem): Promise<string> | null {
    if (page.kind === 'blank') return null;
    const cached = this.#thumbs.get(page.id);
    if (cached) return cached;
    const source = this.sources.find((s) => s.id === page.sourceId)!;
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
