import { copyFeedback } from './copy-feedback.js';
import { bindCopyMenu } from './copy-menu.js';

export function initDiagrams({ model, article, element, toast, svgIcon }) {
  function prepareCopyMenu(node) {
    const bar = node.closest('.diagram').querySelector('.diagram-copy-group');
    const toggle = bar.querySelector('.diagram-toggle');
    const menu = bar.querySelector('.diagram-options');
    toggle.append(svgIcon('chevron'));
    bar.firstElementChild.prepend(svgIcon('copy'));
    const hide = bindCopyMenu(bar, toggle, menu);
    bar.addEventListener('click', event => {
      if (menu.contains(event.target)) hide(true);
    });
    bar.querySelector('.diagram-copy').onclick = async () => {
      await copyFeedback(bar.firstElementChild.disabled ? bar.querySelector('.diagram-copy') : bar.firstElementChild, '源码',
        () => navigator.clipboard.writeText(node.dataset.mermaid), toast, '复制失败，请展开源码后手动复制');
    };
  }
  let mermaidPromise;
  let diagramControllers = [];
  let expandedDiagram = null;
  const DIAGRAM_MIN_SCALE = 0.1;
  const DIAGRAM_MAX_SCALE = 4;
  const DIAGRAM_ZOOM_STEP = 1.25;
  // Inline diagrams never shrink below this just to fit the frame height; taller ones scroll instead.
  const DIAGRAM_READABLE_SCALE = 0.6;
  let diagramRenderRun = 0;
  let diagramExportRun = 0;
  let diagramResizeObserver;
  let diagramResizeFrame = 0;
  const pendingDiagramResizes = new Set();
  // Mermaid configuration is global, so renders and exports take turns.
  let mermaidLock = Promise.resolve();
  function withMermaid(task) {
    const run = mermaidLock.then(task, task);
    mermaidLock = run.catch(() => {});
    return run;
  }
  function diagramConfig(mode) {
    return { startOnLoad: false, securityLevel: 'strict', theme: mode === 'dark' ? 'dark' : 'neutral', fontFamily: getComputedStyle(document.body).fontFamily, suppressErrorRendering: true, maxTextSize: 100000 };
  }
  // Mermaid 11 checks div.getBoundingClientRect().width === wrappingWidth strictly (#7794/#8608),
  // skipping text wrap under fractional DPR or browser zoom (e.g. 200.000015px vs 200px).
  async function renderMermaidSvg(mermaid, id, source) {
    const containerId = `d${id}`;
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (...args) {
      const rect = original.apply(this, args);
      if (
        this.localName === 'div' &&
        this.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        this.parentElement?.localName.toLowerCase() === 'foreignobject' &&
        this.style.whiteSpace === 'nowrap' &&
        /^\d+(?:\.\d+)?px$/.test(this.style.maxWidth) &&
        document.getElementById(containerId)?.contains(this)
      ) {
        const maxWidth = parseFloat(this.style.maxWidth);
        if (Math.abs(rect.width - maxWidth) < 0.5) return new DOMRect(rect.x, rect.y, maxWidth, rect.height);
      }
      return rect;
    };
    try { return await mermaid.render(id, source); }
    finally { Element.prototype.getBoundingClientRect = original; }
  }
  function clampDiagramScale(value) { return Math.min(DIAGRAM_MAX_SCALE, Math.max(DIAGRAM_MIN_SCALE, Math.round(value * 1000) / 1000)); }
  function diagramNaturalSize(svg) {
    const box = svg.viewBox?.baseVal;
    if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
    const rect = svg.getBoundingClientRect();
    return { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
  }
  function diagramFitScale(controller) {
    const { viewport, natural, figure } = controller;
    const style = getComputedStyle(viewport);
    const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const expanded = figure.classList.contains('is-expanded');
    const frameHeight = expanded ? viewport.clientHeight : parseFloat(style.maxHeight) || window.innerHeight * 0.68;
    const widthFit = Math.max(120, viewport.clientWidth - padX) / natural.width;
    const heightFit = Math.max(120, frameHeight - padY) / natural.height;
    // Expanded view shows the whole diagram (small ones may grow up to 2x); inline view never upscales.
    if (expanded) return clampDiagramScale(Math.min(2, widthFit, heightFit));
    return clampDiagramScale(Math.min(1, widthFit, Math.max(heightFit, Math.min(DIAGRAM_READABLE_SCALE, widthFit))));
  }
  function syncDiagramControls(controller) {
    controller.buttons.forEach(button => {
      const action = button.dataset.diagramAction;
      button.disabled = !controller.enabled || (action === 'zoom-out' && controller.scale <= DIAGRAM_MIN_SCALE) || (action === 'zoom-in' && controller.scale >= DIAGRAM_MAX_SCALE);
    });
    controller.output.textContent = `${Math.round(controller.scale * 100)}%`;
  }
  function applyDiagramZoom(controller, nextScale, { anchor = null, reset = false } = {}) {
    if (!controller.enabled || !controller.svg) return;
    const { viewport, canvas, svg, natural } = controller;
    const previous = controller.scale || 1;
    const rect = viewport.getBoundingClientRect();
    const offsetX = anchor ? anchor.clientX - rect.left : viewport.clientWidth / 2;
    const offsetY = anchor ? anchor.clientY - rect.top : viewport.clientHeight / 2;
    const contentX = viewport.scrollLeft + offsetX;
    const contentY = viewport.scrollTop + offsetY;
    controller.scale = clampDiagramScale(nextScale);
    const width = Math.round(natural.width * controller.scale);
    const height = Math.round(natural.height * controller.scale);
    svg.style.width = `${width}px`;
    svg.style.height = `${height}px`;
    svg.style.maxWidth = 'none';
    canvas.style.width = `${width}px`;
    syncDiagramControls(controller);
    if (reset) { viewport.scrollTo({ left: 0, top: 0, behavior: 'auto' }); return; }
    // Keep the point under the cursor (or the viewport center) in place while zooming.
    const ratio = controller.scale / previous;
    viewport.scrollLeft = contentX * ratio - offsetX;
    viewport.scrollTop = contentY * ratio - offsetY;
  }
  function fitDiagram(controller) {
    if (!controller?.enabled) return;
    controller.fitted = true;
    applyDiagramZoom(controller, diagramFitScale(controller), { reset: true });
  }
  function zoomDiagram(controller, nextScale, anchor) {
    controller.fitted = false;
    applyDiagramZoom(controller, nextScale, { anchor });
  }
  function setDiagramState(figure, state, message) {
    figure.dataset.diagramState = state;
    const status = figure.querySelector('.diagram-status');
    if (status) { status.textContent = message; status.hidden = state === 'rendered'; }
    const controller = figure.__diagramController;
    if (controller) { controller.enabled = state === 'rendered'; syncDiagramControls(controller); }
  }
  function showDiagramError(node, message, error) {
    const detail = String(error?.message || error?.str || '').trim().split('\n').slice(0, 6).join('\n');
    node.replaceChildren(element('p', 'diagram-error', message));
    if (detail) node.append(element('pre', 'diagram-error-detail', detail));
  }
  function setExpandedDiagram(controller, open) {
    if (!controller) return;
    if (open && expandedDiagram && expandedDiagram !== controller) setExpandedDiagram(expandedDiagram, false);
    controller.figure.classList.toggle('is-expanded', open);
    document.body.classList.toggle('diagram-expanded', open);
    expandedDiagram = open ? controller : null;
    requestAnimationFrame(() => {
      fitDiagram(controller);
      if (open) controller.viewport.focus({ preventScroll: true });
      else controller.expandButton.focus({ preventScroll: true });
    });
  }
  function observeDiagram(controller) {
    diagramResizeObserver ||= new ResizeObserver(entries => {
      for (const entry of entries) {
        const target = entry.target.closest('.diagram')?.__diagramController;
        if (!target?.fitted || !target.enabled) continue;
        // Inline frames grow with the diagram, so only width changes trigger a refit there.
        const width = Math.round(entry.contentRect.width);
        const height = target.figure.classList.contains('is-expanded') ? Math.round(entry.contentRect.height) : 0;
        if (width === target.observedWidth && height === target.observedHeight) continue;
        target.observedWidth = width;
        target.observedHeight = height;
        pendingDiagramResizes.add(target);
      }
      if (pendingDiagramResizes.size && !diagramResizeFrame) {
        // Defer layout writes out of the ResizeObserver callback to avoid loop notifications.
        diagramResizeFrame = requestAnimationFrame(() => {
          diagramResizeFrame = 0;
          const targets = [...pendingDiagramResizes];
          pendingDiagramResizes.clear();
          for (const target of targets) {
            if (target.fitted && target.enabled && target.viewport.isConnected) fitDiagram(target);
          }
        });
      }
    });
    diagramResizeObserver.observe(controller.viewport);
  }
  function createDiagramController(figure) {
    const viewport = figure.querySelector('.diagram-viewport');
    const canvas = figure.querySelector('.diagram-canvas');
    const svg = canvas?.querySelector('svg');
    if (!viewport || !canvas || !svg) return null;
    const existing = figure.__diagramController;
    if (existing) {
      // Re-render (e.g. theme change): reuse listeners, swap in the new SVG.
      Object.assign(existing, { svg, natural: diagramNaturalSize(svg), enabled: true });
      fitDiagram(existing);
      return existing;
    }
    const controller = { figure, viewport, canvas, svg, natural: diagramNaturalSize(svg), output: figure.querySelector('.diagram-scale'), buttons: [...figure.querySelectorAll('[data-diagram-action]')], expandButton: figure.querySelector('[data-diagram-action="expand"]'), enabled: true, fitted: true, scale: 1, dragging: false, dragX: 0, dragY: 0, scrollX: 0, scrollY: 0 };
    figure.__diagramController = controller;
    diagramControllers.push(controller);
    syncDiagramControls(controller);
    controller.buttons.forEach(button => button.addEventListener('click', () => {
      const action = button.dataset.diagramAction;
      if (action === 'zoom-in') zoomDiagram(controller, controller.scale * DIAGRAM_ZOOM_STEP);
      else if (action === 'zoom-out') zoomDiagram(controller, controller.scale / DIAGRAM_ZOOM_STEP);
      else if (action === 'fit') fitDiagram(controller);
      else if (action === 'expand') setExpandedDiagram(controller, !figure.classList.contains('is-expanded'));
      else if (action === 'copy-png') copyPng(controller, button);
      else if (action === 'export-svg' || action === 'export-png') exportDiagram(controller, action.slice(7));
    }));
    viewport.addEventListener('keydown', event => {
      if (event.key === 'Escape' && figure.classList.contains('is-expanded')) { event.preventDefault(); setExpandedDiagram(controller, false); return; }
      if (!controller.enabled) return;
      if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomDiagram(controller, controller.scale * DIAGRAM_ZOOM_STEP); }
      else if (event.key === '-') { event.preventDefault(); zoomDiagram(controller, controller.scale / DIAGRAM_ZOOM_STEP); }
      else if (event.key === '0') { event.preventDefault(); fitDiagram(controller); }
      else if (event.key === '1') { event.preventDefault(); zoomDiagram(controller, 1); }
    });
    viewport.addEventListener('wheel', event => {
      if (!controller.enabled || (!event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      // Proportional zoom: smooth for trackpad pinch (small deltas), ~20% per mouse wheel notch.
      const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
      zoomDiagram(controller, controller.scale * Math.exp(-Math.max(-120, Math.min(120, delta)) * 0.0025), event);
    }, { passive: false });
    viewport.addEventListener('pointerdown', event => {
      if (!controller.enabled || event.button !== 0 || event.pointerType === 'touch') return;
      controller.dragging = true;
      controller.dragX = event.clientX;
      controller.dragY = event.clientY;
      controller.scrollX = viewport.scrollLeft;
      controller.scrollY = viewport.scrollTop;
      viewport.classList.add('is-dragging');
      viewport.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    viewport.addEventListener('pointermove', event => {
      if (!controller.dragging) return;
      viewport.scrollLeft = controller.scrollX - (event.clientX - controller.dragX);
      viewport.scrollTop = controller.scrollY - (event.clientY - controller.dragY);
    });
    const stopDragging = event => {
      if (!controller.dragging) return;
      controller.dragging = false;
      viewport.classList.remove('is-dragging');
      if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
    };
    viewport.addEventListener('pointerup', stopDragging);
    viewport.addEventListener('pointercancel', stopDragging);
    viewport.addEventListener('dblclick', () => fitDiagram(controller));
    // Two-finger pinch zoom on touch screens; one-finger panning stays native scrolling.
    let pinch = null;
    const touchDistance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY) || 1;
    viewport.addEventListener('touchstart', event => {
      if (controller.enabled && event.touches.length === 2) pinch = { distance: touchDistance(event.touches), scale: controller.scale };
    }, { passive: true });
    viewport.addEventListener('touchmove', event => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const [a, b] = event.touches;
      zoomDiagram(controller, pinch.scale * touchDistance(event.touches) / pinch.distance, { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 });
    }, { passive: false });
    const endPinch = event => { if (event.touches.length < 2) pinch = null; };
    viewport.addEventListener('touchend', endPinch);
    viewport.addEventListener('touchcancel', endPinch);
    observeDiagram(controller);
    fitDiagram(controller);
    return controller;
  }
  function renderDiagrams(sequence, options = {}) { return withMermaid(() => renderDiagramsNow(sequence, options)); }
  async function renderDiagramsNow(sequence, { rerender = false } = {}) {
    if (!rerender) {
      diagramControllers = [];
      expandedDiagram = null;
      document.body.classList.remove('diagram-expanded');
      diagramResizeObserver?.disconnect();
      if (diagramResizeFrame) { cancelAnimationFrame(diagramResizeFrame); diagramResizeFrame = 0; }
      pendingDiagramResizes.clear();
    }
    const nodes = [...article.querySelectorAll('[data-mermaid]')];
    if (!nodes.length) return;
    if (!rerender) nodes.forEach(prepareCopyMenu);
    const run = ++diagramRenderRun;
    const stale = () => sequence !== model.loadSequence || run !== diagramRenderRun;
    try {
      mermaidPromise ||= import('/vendor/mermaid/mermaid.esm.min.mjs').then(module => module.default);
      const mermaid = await mermaidPromise;
      // Mermaid measures label text while laying out; wait for page fonts so boxes match the final glyphs.
      await document.fonts?.ready;
      if (stale()) return;
      const mode = document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light';
      mermaid.initialize(diagramConfig(mode));
      article.dataset.diagramMode = mode;
      for (let i = 0; i < nodes.length; i++) {
        if (stale()) return;
        const node = nodes[i];
        const figure = node.closest('.diagram');
        try {
          const result = await renderMermaidSvg(mermaid, `diagram-${sequence}-${run}-${i}`, node.dataset.mermaid);
          if (stale()) return;
          node.innerHTML = result.svg;
          setDiagramState(figure, 'rendered', '已渲染');
        } catch (error) {
          if (stale()) return;
          showDiagramError(node, '图形暂时无法渲染，可展开下方源码查看。', error);
          setDiagramState(figure, 'error', '图形语法或渲染失败，已保留源码');
        }
      }
    } catch {
      for (const node of nodes) {
        const figure = node.closest('.diagram');
        node.replaceChildren(element('p', 'diagram-error', '图形组件无法加载，可展开下方源码查看。'));
        setDiagramState(figure, 'error', '图形组件无法加载，已保留源码');
      }
      mermaidPromise = null;
      return;
    }
    for (const figure of article.querySelectorAll('.diagram[data-diagram-state="rendered"]')) createDiagramController(figure);
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function diagramFileName(controller, extension) {
    const index = [...article.querySelectorAll('.diagram')].indexOf(controller.figure) + 1;
    const title = (model.current?.title || '图形').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || '图形';
    return `${title}-图${index}.${extension}`;
  }
  async function buildExportSvg(controller) {
    const source = controller.figure.querySelector('[data-mermaid]')?.dataset.mermaid;
    const mode = article.dataset.diagramMode === 'dark' ? 'dark' : 'light';
    const background = getComputedStyle(controller.viewport).backgroundColor;
    const text = await withMermaid(async () => {
      const mermaid = await mermaidPromise;
      // Plain SVG text labels (no foreignObject) keep the file portable and the PNG canvas untainted.
      mermaid.initialize({ ...diagramConfig(mode), htmlLabels: false, flowchart: { htmlLabels: false } });
      try { return (await renderMermaidSvg(mermaid, `diagram-export-${++diagramExportRun}`, source)).svg; }
      finally { mermaid.initialize(diagramConfig(mode)); }
    });
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const svg = doc.documentElement;
    if (doc.querySelector('parsererror') || svg.localName !== 'svg') throw new Error('SVG 解析失败');
    const box = svg.viewBox.baseVal;
    const width = Math.ceil(box?.width || controller.natural.width);
    const height = Math.ceil(box?.height || controller.natural.height);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.style.removeProperty('max-width');
    const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', box?.x || 0);
    rect.setAttribute('y', box?.y || 0);
    rect.setAttribute('width', '100%');
    rect.setAttribute('height', '100%');
    rect.setAttribute('fill', background);
    svg.insertBefore(rect, svg.firstChild);
    return { markup: new XMLSerializer().serializeToString(svg), width, height };
  }
  async function diagramBlob(controller, format) {
    const { markup, width, height } = await buildExportSvg(controller);
    const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
    if (format === 'svg') return blob;
    const ratio = Math.min(3, Math.max(2, window.devicePixelRatio || 1),
      8192 / width, 8192 / height, Math.sqrt(16000000 / (width * height)));
    if (!(ratio >= 1) || width <= 0 || height <= 0) throw new RangeError('图形过大，请下载 SVG');
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = element('canvas');
      canvas.width = Math.floor(width * ratio);
      canvas.height = Math.floor(height * ratio);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve, reject) =>
        canvas.toBlob(png => png ? resolve(png) : reject(new Error('PNG 生成失败')), 'image/png'));
    } finally { URL.revokeObjectURL(url); }
  }
  async function copyPng(controller, button) {
    if (!controller.enabled) return;
    await copyFeedback(button, ' PNG', async () => {
      // Submit a promise during the click so the browser retains user activation.
      if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error();
      const png = diagramBlob(controller, 'png');
      // A permission denial can reject write() before the browser consumes the blob.
      png.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    }, toast, '图片复制失败，请检查剪贴板权限或下载 PNG / SVG');
  }
  async function exportDiagram(controller, format) {
    if (!controller.enabled) return;
    try {
      const blob = await diagramBlob(controller, format);
      downloadBlob(blob, diagramFileName(controller, format));
      toast('已导出 ' + format.toUpperCase());
    } catch (error) { toast(`导出失败：${error.message}`); }
  }
  return renderDiagrams;
}
