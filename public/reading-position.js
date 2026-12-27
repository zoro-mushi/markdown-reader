const selector = '[data-block],h1,h2,h3,h4,h5,h6';
const excerpt = node => node?.textContent.trim().slice(0, 250) || '';

export function positionIndex(texts, position, sections) {
  if (!position.quote) return -1;
  let best = -1, score = -Infinity;
  const expected = position.index ?? position.ratio * (texts.length - 1);
  texts.forEach((text, index) => {
    if (text !== position.quote) return;
    const context = Number(!!position.previous && position.previous === texts[index - 1])
      + Number(!!position.next && position.next === texts[index + 1]);
    const section = position.anchor && sections[index] === position.anchor ? 1 : 0;
    const value = section * 3 + context - Math.abs(expected - index) / texts.length;
    if (value > score) { score = value; best = index; }
  });
  return best;
}

export function readingPosition(article, pane, model) {
  let owner, cached;
  function documentBlocks() {
    if (owner !== model.current || !cached) {
      owner = model.current;
      cached = [...article.querySelectorAll(selector)];
    }
    return cached;
  }
  function blockAt(blocks, y) {
    let low = 0, high = blocks.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (blocks[mid].getBoundingClientRect().top <= y) low = mid + 1;
      else high = mid;
    }
    let index = Math.max(0, low - 1);
    if (index < blocks.length - 1 && blocks[index].getBoundingClientRect().bottom <= y) index++;
    return index;
  }
  function capturePosition() {
    if (!model.current) return null;
    const top = pane.getBoundingClientRect().top;
    const blocks = documentBlocks();
    const index = blockAt(blocks, top + 20);
    const block = blocks[index];
    let heading;
    for (let i = index; i >= 0 && blocks[i]; i--) {
      if (/^H[1-6]$/.test(blocks[i].tagName)) { heading = blocks[i]; break; }
    }
    return {
      id: model.current.id, anchor: heading?.id || '', quote: excerpt(block),
      index, previous: excerpt(blocks[index - 1]), next: excerpt(blocks[index + 1]),
      offset: block ? block.getBoundingClientRect().top - top : 0,
      ratio: Math.max(0, Math.min(1, pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight)))
    };
  }
  function restorePosition(position) {
    if (!position) { pane.scrollTop = 0; return; }
    if (position.id && position.id !== model.current?.id) return;
    const blocks = documentBlocks();
    const exact = blocks[position.index];
    if (exact && excerpt(exact) === position.quote && excerpt(blocks[position.index - 1]) === position.previous &&
        excerpt(blocks[position.index + 1]) === position.next) {
      pane.scrollTop += exact.getBoundingClientRect().top - pane.getBoundingClientRect().top - position.offset;
      return;
    }
    let section = '';
    const sections = blocks.map(node => {
      if (node.matches('h1,h2,h3,h4,h5,h6')) section = node.id;
      return section;
    });
    // Disk progress measures scrollable pixels, not a fraction of all paragraphs.
    // Use the same viewport reference as capture when identical quotes repeat.
    const y = pane.getBoundingClientRect().top + 20 - pane.scrollTop +
      position.ratio * (pane.scrollHeight - pane.clientHeight);
    const index = position.index ?? blockAt(blocks, y);
    const block = blocks[positionIndex(blocks.map(excerpt), { ...position, index }, sections)];
    const heading = position.anchor && document.getElementById(position.anchor);
    if (block) pane.scrollTop += block.getBoundingClientRect().top - pane.getBoundingClientRect().top - position.offset;
    else if (!position.quote && heading && article.contains(heading)) {
      pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
    } else pane.scrollTop = position.ratio * (pane.scrollHeight - pane.clientHeight);
  }
  return { capturePosition, restorePosition };
}
