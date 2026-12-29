import { copyFeedback, resetCopyFeedback } from './copy-feedback.js';
const selector = '.katex, .katex-error';

function source(node) {
  return (node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || node.textContent || '').trim();
}

export function formulaMarkdown(node) {
  if (!node.matches(selector)) return null;
  const delimiter = node.closest('.katex-display') ? '$$' : '$';
  return delimiter + source(node) + delimiter;
}

function closestFormula(node) {
  return (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('eq, eqn');
}

// Expand partial selections before cloning so a visual glyph never loses its TeX annotation.
export function selectionText(range) {
  const copy = range.cloneRange();
  const start = closestFormula(copy.startContainer);
  const end = closestFormula(copy.endContainer);
  if (start) copy.setStartBefore(start);
  if (end) copy.setEndAfter(end);
  if (!start && !end && !copy.commonAncestorContainer.firstChild) return null;
  const fragment = copy.cloneContents();
  if (!fragment.querySelector(selector)) return null;
  for (const formula of fragment.querySelectorAll(selector)) {
    formula.replaceWith(document.createTextNode(formulaMarkdown(formula)));
  }
  fragment.querySelectorAll('.table-actions, .table-col-resizer, .table-resize-guide, .code-bar, .diagram-bar, .diagram-status, [hidden], img').forEach(node => node.remove());
  // Let the browser preserve line breaks, table cells and preformatted code.
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-100000px;top:0;pointer-events:none;opacity:0';
  box.append(fragment);
  document.body.append(box);
  try { return box.innerText; }
  finally { box.remove(); }
}

let embeddedStyles;
async function katexStyles() {
  const sheet = new URL('/vendor/katex/katex.min.css', location.href);
  const response = await fetch(sheet);
  if (!response.ok) throw new Error('KaTeX 样式不可用');
  let css = await response.text();
  // Rasterized SVG images cannot load external fonts. Use the bundled WOFF2 faces.
  const sources = [...css.matchAll(/src:url\((fonts\/[\w-]+\.woff2)\)[^}]+/g)];
  await Promise.all(sources.map(async ([rule, file]) => {
    const font = await fetch(new URL(file, sheet));
    if (!font.ok) throw new Error('KaTeX 字体不可用');
    const bytes = new Uint8Array(await font.arrayBuffer());
    css = css.replace(rule, 'src:url(data:font/woff2;base64,' + btoa(String.fromCharCode(...bytes)) + ') format("woff2")');
  }));
  return css;
}

async function formulaPng(node) {
  const formula = node.cloneNode(true);
  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:inline-block;white-space:nowrap;padding:16px;font-size:22px;background:white;color:#171717';
  if (node.closest('eqn')) wrap.className = 'katex-display';
  wrap.append(formula);
  const measure = document.createElement('div');
  measure.style.cssText = 'position:fixed;left:-100000px;top:0;width:max-content';
  measure.append(wrap);
  document.body.append(measure);
  let width, height;
  try {
    wrap.getBoundingClientRect();
    await document.fonts.ready;
    width = Math.ceil(wrap.scrollWidth);
    height = Math.ceil(wrap.scrollHeight);
  } finally { measure.remove(); }
  const scale = Math.min(3, 8192 / Math.max(width, height), Math.sqrt(16000000 / (width * height)));
  if (!Number.isFinite(scale) || scale < 1) throw new Error('公式过大');
  const style = document.createElement('style');
  embeddedStyles ||= katexStyles().catch(error => { embeddedStyles = null; throw error; });
  style.textContent = await embeddedStyles + '.katex-display{margin:0}';
  wrap.prepend(style);
  const markup = new XMLSerializer().serializeToString(wrap);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + canvas.width + '" height="' + canvas.height +
    '" viewBox="0 0 ' + width + ' ' + height + '"><foreignObject width="100%" height="100%">' + markup + '</foreignObject></svg>';
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await image.decode();
  canvas.getContext('2d').drawImage(image, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败')), 'image/png'));
}

export function initFormulaCopy(article, pane, toast) {
  const bar = document.getElementById('formula-copy');
  const primary = bar.querySelector('[data-format=latex]');
  const options = document.getElementById('formula-options');
  const formats = document.getElementById('formula-formats');
  let target, timer;
  function expand(open) {
    formats.hidden = !open;
    options.setAttribute('aria-expanded', String(open));
  }
  function hide() {
    clearTimeout(timer);
    expand(false);
    bar.hidden = true;
    target = null;
  }
  function show(wrapper) {
    const formula = wrapper?.querySelector(selector);
    if (!formula || !article.contains(formula)) return;
    clearTimeout(timer);
    if (target === formula) return;
    resetCopyFeedback(primary);
    target = formula;
    expand(false);
    bar.hidden = false;
    const rect = formula.getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    const right = Math.min(rect.right, bounds.right - 14);
    bar.style.left = Math.max(6, right - bar.offsetWidth) + 'px';
    const top = rect.top > 48 ? rect.top - bar.offsetHeight - 3 : rect.bottom + 3;
    bar.style.top = Math.min(top, innerHeight - bar.offsetHeight - 6) + 'px';
    bar.classList.toggle('above', rect.top > innerHeight - 130);
  }
  new ResizeObserver(() => {
    if (bar.hidden) return;
    const excess = bar.getBoundingClientRect().right - innerWidth + 6;
    if (excess > 0) bar.style.left = Math.max(6, bar.offsetLeft - excess) + 'px';
  }).observe(bar);
  function deferHide() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!bar.contains(document.activeElement)) hide();
    }, 350);
  }

  document.addEventListener('copy', event => {
    const selection = getSelection();
    if (!selection.rangeCount || selection.isCollapsed || !event.clipboardData || event.defaultPrevented) return;
    const range = selection.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer) || !article.querySelector(selector)) return;
    const text = selectionText(range);
    if (text === null) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  });
  article.addEventListener('pointerover', event => {
    if (!event.buttons && getSelection().isCollapsed) show(closestFormula(event.target));
  });
  article.addEventListener('pointerout', event => {
    const wrapper = closestFormula(event.target);
    if (wrapper && !wrapper.contains(event.relatedTarget)) deferHide();
  });
  article.addEventListener('click', event => {
    if (getSelection().isCollapsed && !event.target.closest('a, .annotation-highlight')) show(closestFormula(event.target));
  });
  article.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('eq, eqn')) {
      event.preventDefault();
      const wrapper = event.target;
      // Focus can scroll an off-screen formula into view. Position after that scroll.
      requestAnimationFrame(() => {
        if (document.activeElement !== wrapper) return;
        show(wrapper);
        if (target) bar.querySelector('button').focus({ preventScroll: true });
      });
    }
  });
  bar.onpointerenter = () => clearTimeout(timer);
  bar.onpointerleave = deferHide;
  bar.addEventListener('focusout', event => { if (!bar.contains(event.relatedTarget)) deferHide(); });
  pane.addEventListener('scroll', hide, { passive: true, capture: true });
  new MutationObserver(() => { if (target && !article.contains(target)) hide(); })
    .observe(article, { childList: true });
  window.addEventListener('resize', hide);
  document.addEventListener('pointerdown', event => { if (!bar.contains(event.target)) hide(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && target) {
      target.closest('eq, eqn')?.focus({ preventScroll: true });
      hide();
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  options.onclick = () => expand(formats.hidden);
  bar.onclick = async event => {
    const format = event.target.closest('[data-format]')?.dataset.format;
    if (!format || !target) return;
    const node = target;
    expand(false);
    if (!article.contains(node)) return;
    const label = { png: ' PNG', latex: ' LaTeX', markdown: ' Markdown' }[format];
    await copyFeedback(primary, label, async () => {
      if (format === 'png') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': formulaPng(node) })]);
      } else {
        await navigator.clipboard.writeText(format === 'latex' ? source(node) : formulaMarkdown(node));
      }
    }, toast, format === 'png' ? '图片复制失败，请改用 LaTeX 或 Markdown' : '复制失败，请检查剪贴板权限');
  };
}
