<script lang="ts">
  import { tick } from 'svelte';
  import type { Editor } from './editor.svelte';
  import type { Thumb } from './pdf-view';
  import type { PageItem } from './types';

  let { editor, onpick }: { editor: Editor; onpick: (gap: number) => void } = $props();

  const CHALKS = ['#eef5ec', '#8fd3ff', '#ffb38a', '#e2b5ff', '#a8e68c', '#ff9fb8'];

  let list: HTMLUListElement;
  let menu: HTMLDivElement;
  let menuGap = 0;

  let thumbs = $state<Record<string, Thumb | 'failed'>>({});
  let current = $state<string>();
  let anchor: string | undefined;

  let drop = $state.raw<{ index: number; after: boolean } | null>(null);
  let drag = $state.raw<{ x: number; y: number } | null>(null);

  const sourceIndex = $derived(new Map(editor.sources.map((s, i) => [s.id, i])));
  const tabStop = $derived(
    editor.pages.some((p) => p.id === current) ? current : editor.pages[0]?.id,
  );

  // ---- Thumbnails, drawn as they scroll into view ----

  function lazyThumb(page: PageItem) {
    return (node: HTMLElement) => {
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (!entry.isIntersecting) return;
          observer.disconnect();
          editor.thumb(page)?.then(
            (url) => (thumbs[page.id] = url),
            () => (thumbs[page.id] = 'failed'),
          );
        },
        { rootMargin: '400px' },
      );
      observer.observe(node);
      return () => observer.disconnect();
    };
  }

  function sheetSize(page: PageItem) {
    const { width, height } = editor.sizeOf(page);
    const percent = 100 / Math.max(width, height);
    return `width:${Math.max(12, width * percent)}%;height:${Math.max(12, height * percent)}%`;
  }

  function describe(page: PageItem, i: number) {
    if (page.kind === 'blank') return `Page ${i + 1}, blank`;
    const source = editor.sources[sourceIndex.get(page.sourceId)!];
    if (page.kind === 'image') return `Page ${i + 1}, image ${source.name}`;
    return `Page ${i + 1}, originally page ${page.index + 1} of ${source.name}`;
  }

  // ---- Selecting ----

  function select(e: MouseEvent, id: string) {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    current = id;
    const ids = editor.pages.map((p) => p.id);
    const from = anchor ? ids.indexOf(anchor) : -1;
    if (e.shiftKey && from >= 0) {
      const to = ids.indexOf(id);
      editor.selected = new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
      return;
    }
    anchor = id;
    // Keyboard and touch have no easy modifier key, so they toggle.
    const toggle = e.ctrlKey || e.metaKey || e.detail === 0 || lastPointer === 'touch';
    if (toggle) {
      const next = new Set(editor.selected);
      if (!next.delete(id)) next.add(id);
      editor.selected = next;
    } else {
      editor.selected = new Set([id]);
    }
  }

  // ---- Keyboard ----

  const cards = () => [...list.querySelectorAll<HTMLElement>('.card')];

  async function focusPage(id: string | undefined) {
    if (!id) return;
    current = id;
    await tick();
    list?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus();
  }

  function keydown(e: KeyboardEvent) {
    const at = editor.pages.findIndex((p) => p.id === current);
    if (at < 0 || e.ctrlKey || e.metaKey) return;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (!editor.selected.size) editor.selected = new Set([editor.pages[at].id]);
      const next =
        editor.pages.slice(at).find((p) => !editor.selected.has(p.id)) ??
        editor.pages.findLast((p) => !editor.selected.has(p.id));
      editor.deleteSelected();
      void focusPage(next?.id);
      return;
    }

    const tops = cards().map((c) => c.getBoundingClientRect().top);
    const columns = Math.max(1, tops.filter((t) => Math.abs(t - tops[0]) < 4).length);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key];
    if (!step) return;
    e.preventDefault();
    if (e.altKey) {
      if (!editor.selected.has(editor.pages[at].id)) editor.selected = new Set([editor.pages[at].id]);
      editor.nudgeSelected(step < 0 ? -1 : 1);
      void focusPage(current);
    } else {
      void focusPage(editor.pages[at + step]?.id);
    }
  }

  // ---- Dragging ----

  let press: { id: string; pointer: number; x: number; y: number; timer?: number } | null = null;
  let suppressClick = false;
  let lastPointer = '';
  let scrollFrame = 0;

  /** Finds the gap nearest to a point on screen. */
  export function showDrop(x: number, y: number) {
    let best = Infinity;
    cards().forEach((card, index) => {
      const r = card.getBoundingClientRect();
      const dx = Math.max(r.left - x, 0, x - r.right);
      const dy = Math.max(r.top - y, 0, y - r.bottom);
      // Prefer the row the pointer is in over a closer card in another row.
      const distance = dx + dy * 4;
      if (distance < best) {
        best = distance;
        drop = { index, after: x > r.left + r.width / 2 };
      }
    });
  }

  export function clearDrop(): number | undefined {
    const gap = drop ? drop.index + (drop.after ? 1 : 0) : undefined;
    drop = null;
    return gap;
  }

  function pointerdown(e: PointerEvent, id: string) {
    lastPointer = e.pointerType;
    suppressClick = false;
    if (e.button !== 0 || editor.busy) return;
    press = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY };
    // On touch screens a swipe scrolls, so dragging starts with a long press.
    if (e.pointerType === 'touch') press.timer = window.setTimeout(startDrag, 350);
  }

  function startDrag() {
    if (!press) return;
    current = press.id;
    if (!editor.selected.has(press.id)) editor.selected = new Set([press.id]);
    drag = { x: press.x, y: press.y };
    showDrop(press.x, press.y);
    autoScroll();
  }

  function pointermove(e: PointerEvent) {
    if (!press || e.pointerId !== press.pointer) return;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6;
    if (!drag) {
      if (!moved) return;
      if (e.pointerType === 'touch') return endDrag();
      startDrag();
    }
    drag = { x: e.clientX, y: e.clientY };
    showDrop(e.clientX, e.clientY);
  }

  function pointerup(e: PointerEvent) {
    if (!press || e.pointerId !== press.pointer) return;
    if (drag) {
      const gap = clearDrop();
      if (gap !== undefined) editor.moveSelected(gap);
      suppressClick = true;
      setTimeout(() => (suppressClick = false));
    }
    endDrag();
  }

  function endDrag() {
    clearTimeout(press?.timer);
    cancelAnimationFrame(scrollFrame);
    press = drag = drop = null;
  }

  function autoScroll() {
    scrollFrame = requestAnimationFrame(() => {
      if (!drag) return;
      const edge = 90;
      const up = edge - drag.y;
      const down = drag.y - (innerHeight - edge);
      const by = up > 0 ? -up / 5 : down > 0 ? down / 5 : 0;
      if (by) {
        scrollBy(0, by);
        showDrop(drag.x, drag.y);
      }
      autoScroll();
    });
  }

  function escape(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    if (drag) {
      endDrag();
      suppressClick = true;
    } else if (!menu.matches(':popover-open')) {
      editor.selected = new Set();
    }
  }

  /** Stops the page scrolling under a finger that is dragging a page. */
  function holdScroll(node: HTMLElement) {
    const stop = (e: TouchEvent) => drag && e.preventDefault();
    node.addEventListener('touchmove', stop, { passive: false });
    return () => node.removeEventListener('touchmove', stop);
  }

  $effect(() => endDrag);

  // ---- Inserting between pages ----

  function openMenu(e: MouseEvent, gap: number) {
    menuGap = gap;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu.showPopover();
    const { width, height } = menu.getBoundingClientRect();
    const x = r.left + r.width / 2 - width / 2;
    menu.style.left = `${Math.min(Math.max(8, x), innerWidth - width - 8)}px`;
    menu.style.top = `${Math.min(r.bottom + 6, innerHeight - height - 8)}px`;
  }

  function choose(action: (gap: number) => void) {
    menu.hidePopover();
    action(menuGap);
  }
</script>

<svelte:window
  onpointermove={pointermove}
  onpointerup={pointerup}
  onpointercancel={endDrag}
  onkeydown={escape}
/>

{#snippet inserter(gap: number, start: boolean)}
  <button
    class={['insert', { start }]}
    tabindex="-1"
    disabled={!!editor.busy}
    aria-label={start ? 'Insert before page 1' : `Insert after page ${gap}`}
    title="Insert here"
    onclick={(e) => openMenu(e, gap)}
  ></button>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<ul bind:this={list} class={{ dragging: drag }} onkeydown={keydown} {@attach holdScroll} aria-label="Pages">
  {#each editor.pages as page, i (page.id)}
    {const chosen = $derived(editor.selected.has(page.id))}
    <li
      class={{
        before: drop?.index === i && !drop.after,
        after: drop?.index === i && drop.after,
        lifted: drag && chosen,
      }}
    >
      {#if i === 0}{@render inserter(0, true)}{/if}
      <button
        class="card"
        data-id={page.id}
        aria-pressed={chosen}
        aria-label={describe(page, i)}
        title={describe(page, i)}
        tabindex={page.id === tabStop ? 0 : -1}
        onfocus={() => (current = page.id)}
        onclick={(e) => select(e, page.id)}
        onpointerdown={(e) => pointerdown(e, page.id)}
        oncontextmenu={(e) => lastPointer === 'touch' && e.preventDefault()}
        {@attach lazyThumb(page)}
      >
        <span class="well">
          <span class="sheet" style={sheetSize(page)}>
            {#if page.kind === 'blank'}
              <span class="note">Blank</span>
            {:else if thumbs[page.id] === 'failed'}
              <span class="note">No preview</span>
            {:else if thumbs[page.id] instanceof HTMLCanvasElement}
              <span class="drawn" {@attach (node) => node.append(thumbs[page.id] as HTMLCanvasElement)}></span>
            {:else if thumbs[page.id]}
              <img src={thumbs[page.id] as string} alt="" draggable="false" />
            {/if}
          </span>
        </span>
        <span class="label">
          {i + 1}
          {#if editor.sources.length > 1 && page.kind !== 'blank'}
            {const s = $derived(sourceIndex.get(page.sourceId)!)}
            <span class="from" style="color:{CHALKS[s % CHALKS.length]}">{editor.sources[s].name}</span>
          {/if}
        </span>
      </button>
      {@render inserter(i + 1, false)}
    </li>
  {/each}
</ul>

<div bind:this={menu} class="menu" popover="auto">
  <button class="btn" onclick={() => choose(onpick)}>PDF or images</button>
  <button class="btn" onclick={() => choose((gap) => editor.addBlank(gap))}>Blank page</button>
</div>

{#if drag}
  <div class="ghost" style="left:{drag.x}px;top:{drag.y}px">
    {editor.selected.size === 1 ? '1 page' : `${editor.selected.size} pages`}
  </div>
{/if}

<style>
  ul {
    --gap: 28px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(204px, 1fr));
    gap: 20px var(--gap);
    max-width: 1500px;
    margin: 0 auto;
    padding: 0 12px;
    list-style: none;
  }
  li {
    position: relative;
  }
  .card {
    display: block;
    width: 100%;
    padding: 12px 8px 8px;
    border: 2px solid transparent;
    border-radius: 10px;
    background: none;
    user-select: none;
    -webkit-touch-callout: none;
    cursor: grab;
  }
  .card:hover {
    background: rgb(238 245 236 / 0.06);
  }
  .card[aria-pressed='true'] {
    border-color: var(--tape);
    background: rgb(244 197 49 / 0.14);
  }
  .card:focus-visible {
    outline: 2px dashed var(--chalk);
  }
  .dragging,
  .dragging .card {
    cursor: grabbing;
  }
  .lifted .card {
    opacity: 0.4;
  }
  .well {
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    place-items: center;
    width: min(180px, 100%);
    aspect-ratio: 1;
    margin: 0 auto;
  }
  .sheet {
    display: grid;
    place-items: center;
    overflow: hidden;
    border-radius: 2px;
    background: #fff;
    box-shadow: 0 3px 10px rgb(0 0 0 / 0.35);
  }
  .drawn {
    display: contents;
  }
  img,
  .drawn :global(canvas) {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
  }
  .note {
    font-size: 0.85rem;
    color: #5d6f68;
  }
  .label {
    display: flex;
    justify-content: center;
    gap: 8px;
    margin-top: 10px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .from {
    overflow: hidden;
    font-size: 0.85rem;
    font-weight: 400;
    line-height: 1.7;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Where dropped pages will land */
  .before::before,
  .after::before {
    content: '';
    position: absolute;
    top: 4px;
    bottom: 4px;
    width: 5px;
    border-radius: 3px;
    background: var(--tape);
  }
  .before::before {
    left: calc(var(--gap) / -2 - 2.5px);
  }
  .after::before {
    right: calc(var(--gap) / -2 - 2.5px);
  }

  .insert {
    position: absolute;
    top: 50%;
    right: calc(var(--gap) / -2);
    z-index: 1;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background:
      linear-gradient(var(--ink), var(--ink)) center / 12px 2px no-repeat,
      linear-gradient(var(--ink), var(--ink)) center / 2px 12px no-repeat,
      var(--chalk);
    opacity: 0;
    transform: translate(50%, -50%);
  }
  .insert.start {
    right: auto;
    left: calc(var(--gap) / -2);
    transform: translate(-50%, -50%);
  }
  li:hover > .insert,
  .insert:focus-visible {
    opacity: 1;
  }
  .insert:hover {
    background-color: var(--tape);
  }
  .dragging .insert {
    visibility: hidden;
  }
  @media (hover: none) {
    .insert {
      opacity: 0.75;
    }
  }

  .menu {
    inset: auto;
    margin: 0;
    padding: 6px;
    border: 1px solid var(--mat-line-strong);
    border-radius: 10px;
    background: var(--mat-deep);
    color: var(--chalk);
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.35);
  }
  .menu .btn {
    display: flex;
    justify-content: flex-start;
    width: 100%;
  }

  .ghost {
    position: fixed;
    z-index: 10;
    padding: 4px 12px;
    border-radius: 6px;
    background: var(--tape);
    color: var(--ink);
    font-weight: 600;
    pointer-events: none;
    transform: translate(14px, 14px);
  }

  @media (max-width: 760px) {
    ul {
      --gap: 20px;
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
