const states = new WeakMap();

export function resetCopyFeedback(button) {
  const previous = states.get(button);
  if (!previous) return;
  clearTimeout(previous.timer);
  button.replaceChildren(...previous.content);
  button.removeAttribute('aria-busy');
  if (previous.label === null) button.removeAttribute('aria-label');
  else button.setAttribute('aria-label', previous.label);
  delete button.dataset.copyState;
  states.delete(button);
}

// Call write synchronously while the clipboard still has the user's activation.
export async function copyFeedback(button, format, write, toast, fallback) {
  if (button.dataset.copyState === 'busy') return;
  resetCopyFeedback(button);
  const state = { content: [...button.childNodes], label: button.getAttribute('aria-label') };
  button.setAttribute('aria-label', state.label || button.textContent.trim());
  states.set(button, state);
  button.setAttribute('aria-busy', 'true');
  button.dataset.copyState = 'busy';
  state.timer = setTimeout(() => { button.textContent = '处理中…'; }, 160);
  try {
    await write();
    if (states.get(button) !== state) return;
    clearTimeout(state.timer);
    button.removeAttribute('aria-busy');
    button.dataset.copyState = 'done';
    button.textContent = '✓ 已复制' + format;
    state.timer = setTimeout(() => resetCopyFeedback(button), 1600);
    if (!button.getClientRects().length) toast('已复制' + format);
  } catch (error) {
    if (states.get(button) !== state) return;
    resetCopyFeedback(button);
    toast(error instanceof RangeError ? error.message : fallback);
  }
}
