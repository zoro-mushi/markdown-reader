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
  function capturePosition() {
    if (!model.current) return null;
    const top = pane.getBoundingClientRect().top;
    const blocks = [...article.querySelectorAll(selector)];
    const index = blocks.findIndex(node => node.getBoundingClientRect().bottom > top + 20);
    const block = blocks[index];
    const heading = blocks.slice(0, index + 1).findLast(node => node.matches('h1,h2,h3,h4,h5,h6'));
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
    const blocks = [...article.querySelectorAll(selector)];
    let section = '';
    const sections = blocks.map(node => {
      if (node.matches('h1,h2,h3,h4,h5,h6')) section = node.id;
      return section;
    });
    const block = blocks[positionIndex(blocks.map(excerpt), position, sections)];
    const heading = position.anchor && document.getElementById(position.anchor);
    if (block) pane.scrollTop += block.getBoundingClientRect().top - pane.getBoundingClientRect().top - position.offset;
    else if (!position.quote && heading && article.contains(heading)) {
      pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
    } else pane.scrollTop = position.ratio * (pane.scrollHeight - pane.clientHeight);
  }
  return { capturePosition, restorePosition };
}
