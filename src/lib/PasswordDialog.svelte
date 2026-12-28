<script lang="ts">
  interface Props {
    name: string;
    wrong: boolean;
    answer: (password: string | null) => void;
  }
  let { name, wrong, answer }: Props = $props();
  let password = $state('');

  function show(dialog: HTMLDialogElement) {
    dialog.showModal();
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    answer(password);
  }
</script>

<dialog
  {@attach show}
  aria-labelledby="password-title"
  oncancel={(e) => {
    e.preventDefault();
    answer(null);
  }}
>
  <form onsubmit={submit}>
    <h2 id="password-title">This PDF needs a password</h2>
    <p>{name}</p>
    <label>
      Password
      <!-- svelte-ignore a11y_autofocus -->
      <input type="password" autocomplete="off" autofocus bind:value={password} aria-invalid={wrong} />
    </label>
    {#if wrong}<p class="wrong" role="alert">That password didn't work. Try again.</p>{/if}
    <p class="note">The PDF you download won't have a password on it.</p>
    <div class="actions">
      <button type="button" class="btn" onclick={() => answer(null)}>Skip this file</button>
      <button class="btn primary">Open</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(400px, calc(100vw - 32px));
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
    margin: 0;
    font-size: 1.3rem;
  }
  p {
    margin: 4px 0 16px;
    overflow-wrap: anywhere;
  }
  label {
    display: grid;
    gap: 4px;
  }
  input {
    min-height: 42px;
    padding: 0 12px;
    border: 1px solid var(--chalk-dim);
    border-radius: 8px;
    background: var(--mat);
  }
  .wrong {
    margin: 8px 0 0;
    color: var(--warn);
  }
  .note {
    margin: 12px 0 20px;
    font-size: 0.9rem;
    color: var(--chalk-dim);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
