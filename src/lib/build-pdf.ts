import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFObjectCopier,
  PDFPageLeaf,
  PDFRef,
  PDFStream,
  PDFString,
} from '@cantoo/pdf-lib';
import type { ImagePage, ImageSource, PageItem, SourceFile } from './types';

const N = (name: string) => PDFName.of(name);
const INHERITABLE = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map(N);

/**
 * Writes the edited PDF.
 *
 * The earliest opened PDF that still has pages is edited in place, which keeps
 * its bookmarks, form fields, links and metadata. Pages from the other PDFs are
 * copied into it. Deleted pages are really removed, not just unlisted, so their
 * content can't be recovered from the saved file.
 */
export async function buildPdf(
  sources: SourceFile[],
  pages: PageItem[],
  /** Last changes to the finished document, such as compression. */
  finish?: (context: PDFContext, pages: { ref: PDFRef; width: number; height: number }[]) => Promise<void>,
): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error('A PDF needs at least one page.');

  const refs = new Map<string, PDFRef>();
  let out: PDFDocument | undefined;

  for (const source of sources) {
    if (source.kind !== 'pdf') continue;
    const items = pages.filter((p) => p.kind === 'page' && p.sourceId === source.id);
    if (items.length === 0) continue;

    const doc = await PDFDocument.load(await source.file.arrayBuffer(), {
      password: source.password ?? '',
      updateMetadata: false,
    });
    const pageRefs = doc.getPages().map((p) => p.ref);
    const kept = items.map((p) => {
      const ref = p.kind === 'page' ? pageRefs[p.index] : undefined;
      if (!ref) throw new Error('A page could not be found in the original PDF.');
      return ref;
    });

    makeSelfContained(doc.context, pageRefs);
    const named = namedDestinations(doc);
    removePages(doc, pageRefs, new Set(kept), named);

    if (!out) {
      out = doc;
      items.forEach((p, i) => refs.set(p.id, kept[i]));
    } else {
      inlineNamedLinks(doc.context, kept, named);
      detachTags(doc.context, kept);
      // One copier per source, so links between its pages still line up.
      const copier = PDFObjectCopier.for(doc.context, out.context);
      items.forEach((p, i) => refs.set(p.id, copier.copy(kept[i])));
    }
  }

  out ??= await PDFDocument.create();
  const { context, catalog } = out;

  const images = new Map(sources.flatMap((s) => (s.kind === 'image' ? [[s.id, s]] : [])));
  for (const p of pages) {
    if (p.kind === 'image') refs.set(p.id, await addImagePage(out, images.get(p.sourceId)!, p));
  }
  await out.flush();

  const treeRef = context.nextRef();
  const kids = pages.map((p) => {
    if (p.kind !== 'blank') return refs.get(p.id)!;
    const leaf = PDFPageLeaf.withContextAndParent(context, treeRef);
    leaf.set(N('MediaBox'), context.obj([0, 0, p.width, p.height]));
    return context.register(leaf);
  });
  for (const ref of kids) context.lookup(ref, PDFDict).set(N('Parent'), treeRef);
  context.assign(treeRef, context.obj({ Type: 'Pages', Kids: kids, Count: kids.length }));
  catalog.set(N('Pages'), treeRef);
  // Custom labels ("i, ii, 1, 2") are tied to positions, which have changed.
  catalog.delete(N('PageLabels'));

  dropUnreachable(context);
  await finish?.(context, pages.map(({ width, height }, i) => ({ ref: kids[i], width, height })));
  return out.save({ addDefaultPage: false, updateFieldAppearances: false, rewrite: true });
}

/** Makes a page with the image as large as fits, centred. */
async function addImagePage(doc: PDFDocument, source: ImageSource, page: ImagePage): Promise<PDFRef> {
  const { context } = doc;
  const bytes = new Uint8Array(await source.file.arrayBuffer());
  const image = source.format === 'jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);

  // Lay out the stored pixels, then let the page's own rotation turn them upright.
  const sideways = source.rotate % 180 !== 0;
  const w = sideways ? page.height : page.width;
  const h = sideways ? page.width : page.height;
  const scale = Math.min(w / image.width, h / image.height);
  const [iw, ih] = [image.width * scale, image.height * scale];
  const matrix = [iw, 0, 0, ih, (w - iw) / 2, (h - ih) / 2].map((n) => n.toFixed(4)).join(' ');

  return context.register(
    PDFPageLeaf.fromMapWithContext(
      new Map(
        (
          context.obj({
            Type: 'Page',
            MediaBox: [0, 0, w, h],
            Rotate: source.rotate,
            Resources: { XObject: { Image: image.ref } },
            Contents: context.register(context.stream(`q ${matrix} cm /Image Do Q`)),
          }) as PDFDict
        ).entries(),
      ),
      context,
    ),
  );
}

/** Pages can inherit settings from the page tree, which is about to be replaced. */
function makeSelfContained(context: PDFContext, pageRefs: PDFRef[]) {
  for (const ref of pageRefs) {
    const page = context.lookup(ref);
    if (!(page instanceof PDFPageLeaf)) continue;
    for (const key of INHERITABLE) {
      const value = page.getInheritableAttribute(key);
      if (value && !page.get(key)) page.set(key, value);
    }
  }
  for (const ref of pageRefs) context.lookupMaybe(ref, PDFDict)?.delete(N('Parent'));
}

type Named = Map<string, PDFArray>;

function text(object: PDFObject | undefined): string | undefined {
  if (object instanceof PDFString || object instanceof PDFHexString) return object.decodeText();
  if (object instanceof PDFName) return object.decodeText();
  return undefined;
}

function namedDestinations({ context, catalog }: PDFDocument): Named {
  const found: Named = new Map();
  const add = (name: string | undefined, value: PDFObject | undefined) => {
    let dest = context.lookup(value);
    if (dest instanceof PDFDict) dest = dest.lookup(N('D'));
    if (name !== undefined && dest instanceof PDFArray) found.set(name, dest);
  };

  const old = catalog.lookup(N('Dests'));
  if (old instanceof PDFDict) for (const [k, v] of old.entries()) add(k.decodeText(), v);

  const seen = new Set<PDFObject>();
  const walk = (node: PDFObject | undefined) => {
    if (!(node instanceof PDFDict) || seen.has(node)) return;
    seen.add(node);
    const names = node.lookup(N('Names'));
    if (names instanceof PDFArray) {
      for (let i = 0; i + 1 < names.size(); i += 2) add(text(names.lookup(i)), names.get(i + 1));
    }
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) walk(kids.lookup(i));
  };
  const names = catalog.lookup(N('Names'));
  if (names instanceof PDFDict) walk(names.lookup(N('Dests')));
  return found;
}

/** The page a link, bookmark or action jumps to, if it is one in this file. */
function targetOf(holder: PDFDict, named: Named): { dest?: PDFArray; page?: PDFRef } {
  let dest = holder.lookup(N('Dest'));
  if (!dest) {
    const action = holder.lookup(N('A'));
    if (action instanceof PDFDict && action.lookup(N('S')) === N('GoTo')) {
      dest = action.lookup(N('D'));
    }
  }
  if (dest && !(dest instanceof PDFArray)) dest = named.get(text(dest) ?? '');
  if (!(dest instanceof PDFArray)) return {};
  const page = dest.get(0);
  return { dest, page: page instanceof PDFRef ? page : undefined };
}

function annotations(context: PDFContext, page: PDFRef): PDFDict[] {
  const annots = context.lookupMaybe(page, PDFDict)?.lookup(N('Annots'));
  if (!(annots instanceof PDFArray)) return [];
  return annots
    .asArray()
    .map((a) => context.lookup(a))
    .filter((a) => a instanceof PDFDict);
}

function inlineNamedLinks(context: PDFContext, pages: PDFRef[], named: Named) {
  for (const page of pages) {
    for (const annot of annotations(context, page)) {
      const { dest } = targetOf(annot, named);
      if (!dest) continue;
      annot.delete(N('A'));
      annot.set(N('Dest'), dest);
    }
  }
}

/**
 * Tags are looked up by number in the document-wide tree, which copied pages
 * leave behind. Left in place, the numbers would match another page's tags.
 */
function detachTags(context: PDFContext, pages: PDFRef[]) {
  for (const page of pages) {
    context.lookup(page, PDFDict).delete(N('StructParents'));
    for (const annot of annotations(context, page)) annot.delete(N('StructParent'));
  }
}

/**
 * Deletes pages along with everything elsewhere in the file that describes
 * them: links and bookmarks to them, their form fields and accessibility tags.
 */
function removePages(doc: PDFDocument, all: PDFRef[], keep: Set<PDFRef>, named: Named) {
  const { context, catalog } = doc;
  const gone = new Set<PDFObject>(all.filter((ref) => !keep.has(ref)));
  if (gone.size === 0) return;

  for (const page of keep) {
    const annots = context.lookup(page, PDFDict).lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const annot = annots.lookup(i);
      if (!(annot instanceof PDFDict)) continue;
      const target = targetOf(annot, named).page;
      if (target && gone.has(target)) annots.remove(i);
    }
  }

  const openAction = catalog.lookup(N('OpenAction'));
  if (openAction) {
    const holder = context.obj({}) as PDFDict;
    holder.set(openAction instanceof PDFDict ? N('A') : N('Dest'), openAction);
    const target = targetOf(holder, named).page;
    if (target && gone.has(target)) catalog.delete(N('OpenAction'));
  }

  const outlines = catalog.lookup(N('Outlines'));
  if (outlines instanceof PDFDict) pruneBookmarks(context, outlines, gone, named);

  // Form field widgets sit both on the page and in the document-wide form.
  const widgets = new Set<PDFObject>();
  for (const ref of gone) {
    for (const annot of annotations(context, ref as PDFRef)) widgets.add(annot);
  }
  const form = catalog.lookup(N('AcroForm'));
  if (form instanceof PDFDict) pruneTree(form, 'Fields', (node) => widgets.has(node));

  const tags = catalog.lookup(N('StructTreeRoot'));
  if (tags instanceof PDFDict) {
    const dropped = pruneTree(tags, 'K', (node, isLeaf) => {
      const page = node.get(N('Pg'));
      return isLeaf && page !== undefined && gone.has(page);
    });
    for (const ref of dropped) context.delete(ref);
  }

  for (const ref of gone) context.delete(ref as PDFRef);
}

/**
 * Removes matching nodes below `root[key]`, and any parent left with no
 * children. Returns the references that were removed.
 */
function pruneTree(
  root: PDFDict,
  key: 'Fields' | 'K',
  matches: (node: PDFDict, isLeaf: boolean) => boolean,
): PDFRef[] {
  const childKey = N(key === 'Fields' ? 'Kids' : 'K');
  const { context } = root;
  const dropped: PDFRef[] = [];
  const seen = new Set<PDFObject>();

  /** True when the holder had child nodes and none are left. */
  const pruneChildren = (holder: PDFDict, name: PDFName): boolean => {
    const value = holder.lookup(name);
    const list = value instanceof PDFArray ? value.asArray().slice() : value ? [holder.get(name)!] : [];
    if (list.length === 0) return false;
    const left = list.filter((child) => {
      const node = context.lookup(child);
      if (!(node instanceof PDFDict) || seen.has(node)) return true;
      seen.add(node);
      const nested = node.lookup(childKey);
      const isLeaf = !hasNodes(nested);
      const drop = matches(node, isLeaf) || (!isLeaf && pruneChildren(node, childKey));
      if (drop && child instanceof PDFRef) dropped.push(child);
      return !drop;
    });
    if (left.length !== list.length) holder.set(name, context.obj(left));
    return left.length === 0;
  };

  const hasNodes = (value: PDFObject | undefined): boolean => {
    if (value instanceof PDFDict) return true;
    if (!(value instanceof PDFArray)) return false;
    return value.asArray().some((v) => context.lookup(v) instanceof PDFDict);
  };

  pruneChildren(root, N(key));
  return dropped;
}

/** Drops bookmarks to deleted pages, keeping any that still have live children. */
function pruneBookmarks(context: PDFContext, parent: PDFDict, gone: Set<PDFObject>, named: Named) {
  const seen = new Set<PDFObject>();

  const prune = (holder: PDFDict): number => {
    const kept: PDFRef[] = [];
    let visible = 0;
    let ref = holder.get(N('First'));
    while (ref instanceof PDFRef && !seen.has(ref)) {
      seen.add(ref);
      const item = context.lookup(ref);
      if (!(item instanceof PDFDict)) break;
      const next = item.get(N('Next'));
      const open = (item.lookupMaybe(N('Count'), PDFNumber)?.asNumber() ?? 0) > 0;
      const below = prune(item);
      const target = targetOf(item, named).page;
      const dead = target !== undefined && gone.has(target);
      if (!dead || item.has(N('First'))) {
        if (dead) {
          item.delete(N('Dest'));
          item.delete(N('A'));
        }
        if (below) item.set(N('Count'), PDFNumber.of(open ? below : -below));
        kept.push(ref);
        visible += 1 + (open ? below : 0);
      }
      ref = next;
    }

    for (const key of ['First', 'Last', 'Count']) holder.delete(N(key));
    kept.forEach((itemRef, i) => {
      const item = context.lookup(itemRef, PDFDict);
      item.delete(N('Prev'));
      item.delete(N('Next'));
      if (i > 0) item.set(N('Prev'), kept[i - 1]);
      if (i < kept.length - 1) item.set(N('Next'), kept[i + 1]);
    });
    if (kept.length) {
      holder.set(N('First'), kept[0]);
      holder.set(N('Last'), kept[kept.length - 1]);
    }
    return visible;
  };

  const visible = prune(parent);
  if (visible) parent.set(N('Count'), PDFNumber.of(visible));
}

/** Removes objects nothing points to any more, such as deleted pages' content. */
function dropUnreachable(context: PDFContext) {
  const reached = new Set<PDFRef>();
  const { Root, Info } = context.trailerInfo;
  const stack: (PDFObject | undefined)[] = [Root, Info];
  while (stack.length) {
    const object = stack.pop();
    if (object instanceof PDFRef) {
      if (reached.has(object)) continue;
      reached.add(object);
      stack.push(context.lookup(object));
    } else if (object instanceof PDFDict) {
      stack.push(...object.values());
    } else if (object instanceof PDFArray) {
      for (const item of object.asArray()) stack.push(item);
    } else if (object instanceof PDFStream) {
      stack.push(object.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reached.has(ref)) context.delete(ref);
  }
}
