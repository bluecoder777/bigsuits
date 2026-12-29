<script lang="ts">
  import type { Editor } from './editor.svelte';

  let { editor, onclose }: { editor: Editor; onclose: () => void } = $props();

  // svelte-ignore state_referenced_locally
  let name = $state(editor.fileName);

  function show(dialog: HTMLDialogElement) {
    dialog.showModal();
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    editor.fileName = name;
    onclose();
    void editor.save();
  }
</script>

<dialog {@attach show} aria-labelledby="save-title" {onclose}>
  <form onsubmit={submit}>
    <h2 id="save-title">Download PDF</h2>
    <label class="name">
      File name
      <span class="field">
        <!-- svelte-ignore a11y_autofocus -->
        <input
          type="text"
          autocomplete="off"
          spellcheck="false"
          autofocus
          onfocus={(e) => e.currentTarget.select()}
          bind:value={name}
        />
        <span aria-hidden="true">.pdf</span>
      </span>
    </label>

    <label class="switch">
      <span>Compress</span>
      <input type="checkbox" role="switch" bind:checked={editor.compress} />
    </label>

    {#if editor.compress}
      <div class="level">
        <label for="level">Compression level</label>
        <output for="level">{editor.compression}%</output>
        <input
          id="level"
          type="range"
          min="5"
          max="100"
          step="5"
          style="--filled:{((editor.compression - 5) / 95) * 100}%"
          aria-valuetext="{editor.compression}%"
          aria-describedby="level-note"
          bind:value={editor.compression}
        />
        <span class="end">Better quality</span>
        <span class="end">Smaller file</span>
        <p id="level-note">Shrinks the pictures in your PDF. Text stays sharp, so a PDF that is mostly text won't get much smaller.</p>
      </div>
    {/if}

    <div class="actions">
      <button type="button" class="btn" onclick={onclose}>Cancel</button>
      <button class="btn primary">Download</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(420px, calc(100vw - 32px));
    padding: 24px;
    border: 0;
    border-radius: 12px;
    background: var(--mat-deep);
    color: var(--chalk);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.5);
  }
  h2 {
    margin: 0 0 16px;
    font-size: 1.3rem;
  }
  .name {
    display: grid;
    gap: 4px;
  }
  .field {
    display: flex;
    align-items: center;
    padding-right: 12px;
    border: 1px solid var(--chalk-dim);
    border-radius: 8px;
    background: var(--mat);
    color: var(--chalk-dim);
  }
  .field:focus-within {
    outline: 3px solid var(--tape);
    outline-offset: 2px;
  }
  .field input {
    flex: 1;
    min-width: 0;
    min-height: 42px;
    padding: 0 2px 0 12px;
    border: 0;
    outline: 0;
    background: none;
    color: var(--chalk);
  }

  .switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    margin-top: 16px;
    cursor: pointer;
  }
  .switch input {
    appearance: none;
    position: relative;
    width: 50px;
    height: 30px;
    margin: 0;
    border: 1px solid var(--chalk-dim);
    border-radius: 15px;
    background: var(--mat);
    cursor: pointer;
    transition: background 0.15s ease;
  }
  .switch input::before {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--chalk);
    transition: transform 0.15s ease;
  }
  .switch input:checked {
    border-color: var(--tape);
    background: var(--tape);
  }
  .switch input:checked::before {
    background: var(--ink);
    transform: translateX(20px);
  }

  .level {
    display: grid;
    grid-template-columns: 1fr auto;
    margin-top: 8px;
  }
  output {
    text-align: right;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .level input {
    grid-column: 1 / -1;
    appearance: none;
    width: 100%;
    height: 32px;
    margin: 0;
    background: none;
    cursor: pointer;
  }
  .level input::-webkit-slider-runnable-track {
    height: 6px;
    border-radius: 3px;
    background: linear-gradient(90deg, var(--tape) var(--filled), #3c6459 var(--filled));
  }
  .level input::-moz-range-track {
    height: 6px;
    border-radius: 3px;
    background: linear-gradient(90deg, var(--tape) var(--filled), #3c6459 var(--filled));
  }
  .level input::-webkit-slider-thumb {
    appearance: none;
    width: 22px;
    height: 22px;
    margin-top: -8px;
    border-radius: 50%;
    background: var(--chalk);
  }
  .level input::-moz-range-thumb {
    width: 22px;
    height: 22px;
    border: 0;
    border-radius: 50%;
    background: var(--chalk);
  }
  .end,
  .level p {
    font-size: 0.9rem;
    color: var(--chalk-dim);
  }
  .level p {
    grid-column: 1 / -1;
    margin: 12px 0 0;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 24px;
  }
  @media (prefers-reduced-motion: reduce) {
    .switch input,
    .switch input::before {
      transition: none;
    }
  }
</style>
