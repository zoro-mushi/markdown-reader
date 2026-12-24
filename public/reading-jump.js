// One temporary return point, independent of document history and saved progress.
export function initReadingJump({ model, pane, capturePosition, restorePosition, svgIcon }) {
  const button = document.getElementById('reading-jump');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let saved, timeout;
  function setReturn(position) {
    clearTimeout(timeout);
    saved = position;
    const label = saved ? '返回原处' : '返回顶部';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.replaceChildren(svgIcon(saved ? 'history' : 'up'));
    if (saved) {
      button.append('返回原处');
      timeout = setTimeout(() => { setReturn(null); update(); }, 12000);
    }
  }
  function update() {
    if (saved && (saved.id !== model.current?.id || model.review.active)) setReturn(null);
    const short = !saved && pane.scrollHeight <= 2 * pane.clientHeight;
    const hide = !model.current || model.review.active || short || (!saved && pane.scrollTop < pane.clientHeight);
    if (button.hidden !== hide) button.hidden = hide;
  }
  function layout() {
    const rect = pane.getBoundingClientRect();
    button.style.right = (innerWidth - rect.right + 24) + 'px';
    button.style.bottom = (innerHeight - rect.bottom + 20) + 'px';
    update();
  }
  function move(top) {
    if (!model.current || model.review.active || !pane.scrollHeight) return;
    const target = top ? 0 : pane.scrollHeight - pane.clientHeight;
    if (Math.abs(pane.scrollTop - target) < 1) return;
    setReturn(capturePosition());
    pane.scrollTo({ top: target, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    update();
  }
  function back() {
    if (!saved || saved.id !== model.current?.id || model.review.active) return;
    pane.scrollTo({ top: pane.scrollTop, behavior: 'instant' });
    restorePosition(saved);
    setReturn(null);
    update();
  }
  setReturn(null);
  button.onclick = () => saved ? back() : move(true);
  const observer = new ResizeObserver(layout);
  observer.observe(pane);
  observer.observe(document.getElementById('document-view'));
  window.addEventListener('resize', layout);
  return { update, top: () => move(true), end: () => move(false), back, canReturn: () => !!saved };
}
