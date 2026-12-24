// Shared by inline tables and diagrams, including the expanded diagram viewport.
let active;
function watchDismissal(signal) {
  document.addEventListener('pointerdown', event => {
    if (active && !active.bar.contains(event.target)) active.hide();
  }, { signal });
  window.addEventListener('keydown', event => {
    if (active && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      active.hide(true);
    }
  }, { capture: true, signal });
}

export function closeCopyMenu() { active?.hide(); }

export function bindCopyMenu(bar, toggle, menu) {
  function hide(restore) {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (active?.bar === bar) {
      active.controller.abort();
      active = null;
    }
    if (restore) toggle.focus({ preventScroll: true });
  }
  toggle.onclick = () => {
    if (!menu.hidden) return hide();
    closeCopyMenu();
    active = { bar, hide, controller: new AbortController() };
    watchDismissal(active.controller.signal);
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    const { top, bottom } = toggle.getBoundingClientRect();
    const bounds = bar.closest('.diagram.is-expanded, #reading-pane').getBoundingClientRect();
    const below = bounds.bottom - bottom, above = top - bounds.top;
    menu.classList.toggle('above', above > below);
    menu.style.maxHeight = Math.max(90, Math.max(above, below) - 12) + 'px';
  };
  bar.onfocusout = event => {
    if (!menu.hidden && !bar.contains(event.relatedTarget)) hide();
  };
  return hide;
}
