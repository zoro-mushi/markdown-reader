// Search one continuous run at a time. Inline emphasis, links and reading marks
// are transparent, but table cells, paragraphs and hidden answers are boundaries.
const boundaries = 'p,li,ul,ol,pre,th,td,h1,h2,h3,h4,h5,h6,blockquote,br,hr,div,section';
const skip = '.diagram,.katex,.katex-error,button,.table-actions,.table-col-resizer,.table-resize-guide,.code-bar,.cloze-gap,script,style,[hidden]';

export function searchRuns(article, query) {
  const matches = [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  let section = '正文';
  let text = '', nodes = [];
  function flush() {
    if (!nodes.length) return;
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      if (matches.length >= 3000) break;
      const start = match.index, end = start + match[0].length;
      const hit = { marks: [], section, offset: Math.min(start, 48), length: end - start, context: text.slice(Math.max(0, start - 48), end + 48) };
      matches.push(hit);
      while (nodes[cursor].end <= start) cursor++;
      for (let i = cursor; i < nodes.length && nodes[i].start < end; i++) {
        const entry = nodes[i];
        entry.ranges.push({ hit, from: Math.max(0, start - entry.start), to: Math.min(entry.end, end) - entry.start });
      }
    }
    for (const { node, ranges } of nodes) {
      if (!ranges.length) continue;
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const { hit, from, to } of ranges) {
        const mark = document.createElement('mark');
        mark.dataset.search = 'true';
        mark.textContent = node.data.slice(from, to);
        hit.marks.push(mark);
        fragment.append(node.data.slice(offset, from), mark);
        offset = to;
      }
      fragment.append(node.data.slice(offset));
      node.replaceWith(fragment);
    }
    text = '';
    nodes = [];
  }
  function visit(parent) {
    for (const child of [...parent.childNodes]) {
      if (matches.length >= 3000) return;
      if (child.nodeType === Node.TEXT_NODE && child.data) {
        const start = text.length;
        text += child.data;
        nodes.push({ node: child, start, end: text.length, ranges: [] });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.matches(skip)) { flush(); continue; }
        const boundary = child.matches(boundaries);
        if (boundary) flush();
        if (/^H[1-6]$/.test(child.tagName)) {
          const label = child.cloneNode(true);
          label.querySelectorAll(skip).forEach(node => node.remove());
          section = label.textContent.trim() || '正文';
        }
        visit(child);
        if (boundary) flush();
      }
    }
  }
  visit(article);
  flush();
  return matches;
}

export function nearestMatch(matches, previous, index) {
  if (!previous) return 0;
  let best = Math.min(index, matches.length - 1), distance = Infinity;
  matches.forEach((hit, i) => {
    if (hit.context !== previous.context) return;
    const delta = Math.abs(i - index);
    if (delta < distance) { best = i; distance = delta; }
  });
  return best;
}
