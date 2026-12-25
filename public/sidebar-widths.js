// Keep preferred widths separate from the temporary limits of a smaller window.
export function initSidebarWidths(loadPreference, savePreference, capturePosition, restorePosition) {
  const key = 'moye_sidebar_widths';
  const limits = { library: [240, 480], outline: [175, 360] };
  const preferred = loadPreference(key, {}, JSON.parse, value =>
    value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([name, width]) => name in limits &&
      Number.isFinite(width) && width >= limits[name][0] && width <= limits[name][1]));
  const panels = Object.fromEntries(Object.keys(limits).map(name => [name, document.getElementById(name)]));
  const readingWidths = loadPreference('moye_reading_widths', {}, JSON.parse, value =>
    value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, width]) => ['annotations', 'clozes', 'results', 'type', 'bookmarks'].includes(key) &&
      Number.isFinite(width) && width >= 240 && width <= 460));
  const tab = () => panels.outline.dataset.panel;
  const reading = () => tab() !== 'toc';
  let widths = {}, maximums = {};
  let drag = null;
  const visible = name => getComputedStyle(panels[name]).display !== 'none';
  const defaults = () => ({
    library: innerWidth <= 1150 ? 240 : 274,
    outline: innerWidth <= 1150 ? 175 : innerWidth >= 1600 ? 230 : 212
  });
  function refresh() {
    limits.outline = reading() ? [240, 460] : [175, 360];
    const desktop = { library: innerWidth > 700, outline: innerWidth > 950 };
    const active = Object.fromEntries(Object.keys(limits).map(name => [name, desktop[name] && visible(name)]));
    const outlineMargin = active.outline ? parseFloat(getComputedStyle(panels.outline).marginRight) : 0;
    // Reserve 480px for the reading pane, including its inner padding.
    const budget = innerWidth - 480 - outlineMargin - 6 * Object.values(active).filter(Boolean).length;
    widths = { ...defaults(), ...preferred };
    if (reading()) widths.outline = readingWidths[tab()] ?? (tab() === 'annotations' ? 338 : 322);
    if (active.library) widths.library = Math.min(widths.library, Math.max(240, budget - (active.outline ? limits.outline[0] : 0)));
    if (active.outline) widths.outline = Math.min(widths.outline, Math.max(limits.outline[0], budget - (active.library ? widths.library : 0)));
    for (const name of Object.keys(limits)) {
      const other = name === 'library' ? 'outline' : 'library';
      maximums[name] = Math.max(limits[name][0], Math.min(limits[name][1], budget - (active[other] ? widths[other] : 0)));
      document.documentElement.style.setProperty(`--${name}-width`, `${widths[name]}px`);
      const handle = document.getElementById(`${name}-resizer`);
      handle.setAttribute('aria-valuemin', limits[name][0]);
      handle.setAttribute('aria-valuemax', maximums[name]);
      handle.setAttribute('aria-valuenow', widths[name]);
      handle.setAttribute('aria-valuetext', `${widths[name]} 像素`);
    }
    for (const [name, buttonId, mobileClass] of [['library', 'toggle-library', 'library-mobile'], ['outline', 'toc-toggle', 'toc-mobile']]) {
      const shown = (desktop[name] ? visible(name) : document.body.classList.contains(mobileClass)) &&
        (name !== 'outline' || tab() === 'toc');
      const button = document.getElementById(buttonId);
      button.setAttribute('aria-expanded', shown);
      button.setAttribute('aria-label', `${shown ? '收起' : '展开'}${name === 'library' ? '文档库' : '章节目录'}`);
    }
  }
  function setWidth(name, width) {
    const value = Math.round(Math.max(limits[name][0], Math.min(maximums[name], width)));
    if (name === 'outline' && reading()) readingWidths[tab()] = value;
    else preferred[name] = value;
    refresh();
  }
  const save = name => name === 'outline' && reading()
    ? savePreference('moye_reading_widths', JSON.stringify(readingWidths))
    : savePreference(key, JSON.stringify(preferred));
  function finish() {
    if (!drag) return;
    const { name, handle, pointerId, position } = drag;
    drag = null;
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    document.body.classList.remove('resizing-sidebar');
    if (position) restorePosition(position);
    save(name);
  }
  for (const name of Object.keys(limits)) {
    const handle = document.getElementById(`${name}-resizer`);
    const direction = name === 'library' ? 1 : -1;
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      handle.focus();
      drag = { name, handle, position: capturePosition(), pointerId: event.pointerId, x: event.clientX, width: widths[name] };
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add('resizing-sidebar');
    });
    handle.addEventListener('pointermove', event => {
      if (drag?.handle !== handle || event.pointerId !== drag.pointerId) return;
      setWidth(name, drag.width + direction * (event.clientX - drag.x));
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, finish);
    const reset = () => {
      const position = capturePosition();
      if (name === 'outline' && reading()) delete readingWidths[tab()];
      else delete preferred[name];
      refresh();
      if (position) restorePosition(position);
      save(name);
    };
    handle.addEventListener('dblclick', reset);
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Enter') return reset();
      const position = capturePosition();
      const step = event.shiftKey ? 32 : 8;
      setWidth(name, event.key === 'Home' ? limits[name][0] : event.key === 'End' ? maximums[name] :
        widths[name] + (event.key === 'ArrowRight' ? 1 : -1) * direction * step);
      if (position) restorePosition(position);
      save(name);
    });
  }
  window.addEventListener('resize', () => { finish(); refresh(); });
  window.addEventListener('blur', finish);
  refresh();
  return refresh;
}
