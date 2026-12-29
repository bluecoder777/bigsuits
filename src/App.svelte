<script lang="ts">
  import { Editor } from './lib/editor.svelte';
  import PageGrid from './lib/PageGrid.svelte';
  import PasswordDialog from './lib/PasswordDialog.svelte';
  import SaveDialog from './lib/SaveDialog.svelte';

  const editor = new Editor();
  let picker: HTMLInputElement;
  let pickGap: number | undefined;
  let grid = $state<PageGrid>();
  let fileOver = $state(false);
  let saving = $state(false);

  const open = $derived(editor.sources.length > 0);

  function pick(gap?: number) {
    pickGap = gap;
    picker.click();
  }

  function picked() {
    const files = [...(picker.files ?? [])];
    picker.value = '';
    if (files.length) void editor.addFiles(files, pickGap);
  }

  function close() {
    if (editor.unsaved && !confirm('Close without downloading your changes?')) return;
    editor.close();
  }

  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;

  function dragover(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    fileOver = true;
    grid?.showDrop(e.clientX, e.clientY);
  }

  function dragleave(e: DragEvent) {
    if (e.relatedTarget) return;
    fileOver = false;
    grid?.clearDrop();
  }

  function drop(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const gap = grid?.clearDrop();
    fileOver = false;
    if (saving) return;
    void editor.addFiles([...e.dataTransfer!.files], gap);
  }

  function save() {
    if (!editor.busy && editor.pages.length) saving = true;
  }

  function keydown(e: KeyboardEvent) {
    if (!open || saving || editor.passwordFor || !(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) editor.undo();
    else if (key === 'y' || (key === 'z' && e.shiftKey)) editor.redo();
    else if (key === 's') save();
    else if (key === 'a') editor.selected = new Set(editor.pages.map((p) => p.id));
    else return;
    e.preventDefault();
  }

  function beforeunload(e: BeforeUnloadEvent) {
    if (editor.unsaved) e.preventDefault();
  }
</script>

<svelte:window
  ondragover={dragover}
  ondragleave={dragleave}
  ondrop={drop}
  onkeydown={keydown}
  onbeforeunload={beforeunload}
/>

<input
  bind:this={picker}
  type="file"
  accept="application/pdf,.pdf,image/*"
  multiple
  hidden
  aria-label="Choose PDF or image files"
  onchange={picked}
/>

{#if open}
  <header>
    <button class="btn name" onclick={close} title="Close and start over">bigsuits</button>
    <div class="tools" role="toolbar" aria-label="Edit pages">
      <button class="btn" disabled={!!editor.busy} onclick={() => pick()}>Add files</button>
      <button class="btn" disabled={!!editor.busy} onclick={() => editor.addBlank()}>Add blank page</button>
      <button
        class="btn"
        disabled={!!editor.busy || editor.selected.size === 0}
        onclick={() => editor.deleteSelected()}
      >
        Delete{editor.selected.size ? ` (${editor.selected.size})` : ''}
      </button>
      <button class="btn" disabled={!!editor.busy || !editor.canUndo} onclick={() => editor.undo()}>Undo</button>
      <button class="btn" disabled={!!editor.busy || !editor.canRedo} onclick={() => editor.redo()}>Redo</button>
      {#if editor.hasImages}
        <label class="paper">
          Image page size
          <select bind:value={editor.imagePaper} disabled={!!editor.busy}>
            <option value="image">Same as image</option>
            <option value="a4">A4</option>
            <option value="letter">US Letter</option>
          </select>
        </label>
      {/if}
    </div>
    <button
      class="btn primary"
      disabled={!!editor.busy || editor.pages.length === 0}
      onclick={save}
    >
      Download PDF
    </button>
  </header>
{/if}

{#if editor.error}
  <p class="error" role="alert">
    {editor.error}
    <button class="btn" onclick={() => (editor.error = null)}>Dismiss</button>
  </p>
{/if}

{#if open}
  <main class="work">
    {#if editor.pages.length}
      <PageGrid bind:this={grid} {editor} onpick={pick} />
    {:else}
      <div class="empty">
        <p>Every page has been deleted. Undo, or add pages to carry on.</p>
        <button class="btn primary" onclick={() => editor.undo()}>Undo</button>
      </div>
    {/if}
  </main>
  <footer class="bar">
    <span aria-live="polite">{editor.busy ? `${editor.busy}…` : editor.status}</span>
    <span class="hint">Drag pages to move them. Hold Ctrl or Shift to select several.</span>
    <span>{editor.pages.length} {editor.pages.length === 1 ? 'page' : 'pages'}</span>
  </footer>
{:else}
  <main class="landing">
    <div class="pitch">
      <p class="wordmark">bigsuits</p>
      <h1>Edit PDFs without uploading them.</h1>
      <p>
        Add, delete and reorder pages, or turn images into a PDF. Your files are opened, edited and saved right here in your
        browser, and never leave your device.
      </p>
    </div>
    <button class={['sheet', { over: fileOver }]} disabled={!!editor.busy} onclick={() => pick()}>
      <span class="cut"></span>
      <strong>{editor.busy ? `${editor.busy}…` : 'Drop PDFs or images here'}</strong>
      <span class="choose">{editor.busy ? 'Large files take a moment' : 'or click to choose files'}</span>
    </button>
  </main>
{/if}

{#if saving}
  <SaveDialog {editor} onclose={() => (saving = false)} />
{/if}

{#if editor.passwordFor}
  <PasswordDialog {...editor.passwordFor} />
{/if}

<style>
  header {
    position: sticky;
    top: 0;
    z-index: 5;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    padding: 10px 20px;
    background: var(--mat-deep);
  }
  .name {
    padding-inline: 4px;
    font-size: 1.25rem;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .tools {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    gap: 2px;
  }
  .paper {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-inline: 14px;
    color: var(--chalk-dim);
  }
  select {
    min-height: 34px;
    padding: 0 8px;
    border: 1px solid var(--chalk-dim);
    border-radius: 8px;
    background: var(--mat);
    color: var(--chalk);
    font: inherit;
  }
  .error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin: 0;
    padding: 8px 20px;
    background: #5a2119;
    color: #ffe9e3;
  }
  .work {
    padding: 28px 20px 96px;
  }
  .empty {
    display: grid;
    justify-items: center;
    gap: 8px;
    padding: 18vh 20px;
    text-align: center;
  }
  .bar {
    position: fixed;
    inset: auto 0 0;
    z-index: 5;
    display: flex;
    justify-content: space-between;
    gap: 16px;
    padding: 8px 20px;
    background: var(--mat-deep);
    font-size: 0.9rem;
    font-variant-numeric: tabular-nums;
  }
  .hint {
    color: var(--chalk-dim);
  }

  .landing {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
    align-items: center;
    gap: clamp(32px, 7vw, 112px);
    max-width: 1120px;
    min-height: 100dvh;
    margin: 0 auto;
    padding: 40px 24px;
  }
  .wordmark {
    margin: 0 0 28px;
    font-size: 1.5rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--tape);
  }
  h1 {
    margin: 0 0 20px;
    font-size: clamp(2.4rem, 5.4vw, 4.25rem);
    font-weight: 700;
    line-height: 1.02;
    letter-spacing: -0.035em;
    text-wrap: balance;
  }
  .pitch p:last-child {
    max-width: 46ch;
    margin: 0;
    font-size: 1.15rem;
    color: var(--chalk-dim);
  }
  .sheet {
    position: relative;
    display: grid;
    place-content: center;
    gap: 4px;
    justify-self: center;
    width: min(100%, 340px);
    aspect-ratio: 210 / 297;
    border: 0;
    border-radius: 3px;
    background: #fdfdfb;
    color: var(--ink);
    box-shadow: 0 18px 40px rgb(0 0 0 / 0.3);
    transform: rotate(2.5deg);
    transition: transform 0.2s ease;
  }
  .sheet:hover:not(:disabled),
  .sheet.over {
    transform: rotate(0);
  }
  .sheet:disabled {
    cursor: progress;
  }
  .cut {
    position: absolute;
    inset: 18px;
    border: 2px dashed #9fb3aa;
    border-radius: 2px;
  }
  .over .cut {
    border-color: var(--ink);
    background: rgb(244 197 49 / 0.35);
  }
  .sheet strong,
  .choose {
    position: relative;
    max-width: 260px;
    overflow-wrap: anywhere;
  }
  .sheet strong {
    font-size: 1.4rem;
  }
  .choose {
    color: #4b5f57;
  }

  @media (max-width: 760px) {
    .landing {
      grid-template-columns: minmax(0, 1fr);
      align-content: center;
      gap: 36px;
    }
    .sheet {
      width: 220px;
    }
    .sheet strong {
      max-width: 160px;
      font-size: 1.2rem;
    }
    header {
      padding: 8px 12px;
    }
    header .primary {
      order: 1;
      margin-left: auto;
    }
    .tools {
      order: 2;
      flex: 1 0 100%;
    }
    .tools .btn {
      padding: 0 7px;
      font-size: 0.9rem;
    }
    .hint {
      display: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .sheet {
      transition: none;
    }
  }
</style>
