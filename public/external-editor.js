export function computeCodeLineColumn(baseLine, lineEnd, codeOffset, prefixText) {
  const text = String(prefixText ?? '');
  const start = Number.isInteger(baseLine) && baseLine >= 1 ? baseLine : 1;
  const offset = Number.isInteger(codeOffset) && codeOffset >= 0 ? codeOffset : 0;
  const subLines = (text.match(/\n/g) || []).length;
  const rawLine = start + offset + subLines;
  const maxLine = Number.isInteger(lineEnd) && lineEnd >= start ? Math.max(start, lineEnd - offset) : rawLine;
  const line = Math.min(maxLine, Math.max(start, rawLine));
  const column = text.length - text.lastIndexOf('\n');
  return { line, column: Math.max(1, column) };
}

export function computeBlockSubLine(baseLine, lineEnd, entries, targetOffset) {
  const start = Number.isInteger(baseLine) && baseLine >= 1 ? baseLine : 1;
  let subLines = 0;
  for (const entry of entries || []) {
    if (entry.start >= targetOffset) break;
    if (entry.atomic) continue;
    const len = Math.min(entry.text.length, Math.max(0, targetOffset - entry.start));
    if (len <= 0) continue;
    const matches = entry.text.slice(0, len).match(/\n/g);
    if (matches) subLines += matches.length;
  }
  const rawLine = start + subLines;
  const line = Number.isInteger(lineEnd) && lineEnd >= start ? Math.min(lineEnd, Math.max(start, rawLine)) : rawLine;
  return { line, column: 1 };
}

function parsePositiveInt(raw) {
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value >= 1 ? value : null;
}

function codePrefixBeforePoint(codeEl, container, offset) {
  const point = document.createRange();
  try {
    point.setStart(container, offset);
    point.collapse(true);
  } catch {
    return '';
  }
  let text = '';
  const walk = parent => {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child === container) {
          text += (child.nodeValue || '').slice(0, offset);
          return true;
        }
        const cmp = point.comparePoint(child, 0);
        if (cmp > 0) return true;
        text += child.nodeValue || '';
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      if (child.classList.contains('cloze-gap')) {
        if (child === container || child.contains(container)) return true;
        const cmp = point.comparePoint(child, 0);
        if (cmp > 0) return true;
        if (!child.classList.contains('cloze-gap-continuation')) text += child.dataset.answer || '';
        continue;
      }
      if (child.matches('button,input,textarea,select,.code-bar,script,style')) continue;
      if (child === container) {
        for (let i = 0; i < Math.min(offset, child.childNodes.length); i++) {
          const item = child.childNodes[i];
          if (item.nodeType === Node.TEXT_NODE) text += item.nodeValue || '';
          else if (item.nodeType === Node.ELEMENT_NODE && walk(item)) return true;
        }
        return true;
      }
      if (point.comparePoint(child, 0) > 0) return true;
      if (walk(child)) return true;
    }
    return false;
  };
  walk(codeEl);
  return text;
}

export function resolveRangeLocation(range, article, getReadingEntries, getReadingOffset) {
  if (!range || !article) return null;
  const startNode = range.startContainer;
  const startEl = startNode?.nodeType === Node.ELEMENT_NODE ? startNode : startNode?.parentElement;
  if (!startEl || !article.contains(startEl)) return null;

  const codeBlock = startEl.closest('.code-block[data-line], pre[data-line]');
  if (codeBlock && article.contains(codeBlock)) {
    const baseLine = parsePositiveInt(codeBlock.dataset.line);
    if (!baseLine) return null;
    const lineEnd = parsePositiveInt(codeBlock.dataset.lineEnd);
    const codeOffset = codeBlock.dataset.codeOffset === '0' ? 0 : 1;
    const codeEl = codeBlock.querySelector('code') || codeBlock;
    const prefix = codeEl.contains(startNode) ? codePrefixBeforePoint(codeEl, startNode, range.startOffset) : '';
    return computeCodeLineColumn(baseLine, lineEnd, codeOffset, prefix);
  }

  const tr = startEl.closest('tr[data-line]');
  if (tr && article.contains(tr)) {
    const line = parsePositiveInt(tr.dataset.line);
    return line ? { line, column: 1 } : null;
  }

  const block = startEl.closest('[data-line]');
  if (!block || !article.contains(block)) return null;
  const baseLine = parsePositiveInt(block.dataset.line);
  if (!baseLine) return null;
  const lineEnd = parsePositiveInt(block.dataset.lineEnd);
  if (typeof getReadingEntries === 'function' && typeof getReadingOffset === 'function') {
    const entries = getReadingEntries(block);
    const targetOffset = getReadingOffset(entries, startNode, range.startOffset, 'start');
    return computeBlockSubLine(baseLine, lineEnd, entries, targetOffset);
  }
  return { line: baseLine, column: 1 };
}

export function resolveViewportLine(article, pane) {
  if (!article || !pane) return 1;
  if (pane.scrollTop <= 8) return 1;
  const limit = pane.getBoundingClientRect().top + 20;
  const nodes = [...article.querySelectorAll('[data-line]')];
  const visible = nodes.filter(node => {
    const rect = node.getBoundingClientRect();
    return (rect.width > 0 || rect.height > 0) && rect.bottom > limit;
  });
  for (const node of visible) {
    const hasVisibleChild = visible.some(other => other !== node && node.contains(other));
    if (!hasVisibleChild) {
      return parsePositiveInt(node.dataset.line) || 1;
    }
  }
  return 1;
}

export function createExternalEditorClient({ model, api, toast, article, pane, getReadingEntries, getReadingOffset }) {
  let lastOpenAt = 0;

  function label() {
    return model.editor?.label || '外部编辑器';
  }

  function enabled() {
    return Boolean(model.editor?.enabled);
  }

  function viewportLine() {
    return resolveViewportLine(article, pane);
  }

  function resolveRange(range) {
    return resolveRangeLocation(range, article, getReadingEntries, getReadingOffset);
  }

  async function open({ id = model.current?.id, line, column } = {}) {
    if (!enabled() || !id) return false;
    const now = Date.now();
    if (now - lastOpenAt < 300) return false;
    lastOpenAt = now;
    const payload = { id };
    if (Number.isInteger(line) && line >= 1) payload.line = line;
    if (Number.isInteger(column) && column >= 1) payload.column = column;
    try {
      const result = await api('system/open-editor', payload);
      const name = result.label || label();
      toast(result.lineApplied && payload.line ? `已在 ${name} 中打开（第 ${payload.line} 行）` : `已在 ${name} 中打开文档`);
      return true;
    } catch (error) {
      toast(error.message);
      return false;
    }
  }

  function openForRecord(recordId) {
    if (!enabled() || !model.current?.id || !recordId) return Promise.resolve(false);
    const marks = [...article.querySelectorAll('.annotation-highlight,.cloze-gap,.cloze-answer')];
    const target = marks.find(node => (node.dataset.annotationId || node.dataset.clozeId) === recordId);
    let location = null;
    if (target) {
      const range = document.createRange();
      range.setStartBefore(target);
      range.collapse(true);
      location = resolveRange(range);
    }
    return open({ id: model.current.id, line: location?.line, column: location?.column });
  }

  return { enabled, label, viewportLine, resolveRange, open, openForRecord };
}
