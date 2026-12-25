const $ = selector => document.querySelector(selector);
function node(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function initNavigation({ pane, model, goToAnchor, svgIcon, toast, selectMatch, panel }) {
  const toc = $('#toc'), steps = $('#chapter-steps'), levels = $('#levels');
  const tiers = [...levels.children];
  const rows = [], byId = new Map();
  let current = -1, pinned, depth = 6;
  function reveal() {
    for (const [index, button] of tiers.entries()) {
      button.setAttribute('aria-pressed', depth === [1, 2, 6][index]);
    }
    for (const item of rows) {
      item.row.hidden = !item.onPath && !!item.parent && (item.parent.row.hidden || item.parent.folded);
      item.fold.setAttribute('aria-expanded', !item.folded);
      item.fold.textContent = item.folded ? '›' : '⌄';
    }
    const active = rows[current]?.row;
    if (active && toc.clientHeight) active.scrollIntoView({ block: 'nearest' });
  }
  tiers.forEach((button, i) => button.onclick = () => {
    depth = [1, 2, 6][i];
    for (const item of rows) item.folded = item.heading.level >= depth;
    reveal();
  });
  function render(headings) {
    rows.length = 0;
    byId.clear();
    toc.replaceChildren();
    current = -1;
    pinned = null;
    const stack = [];
    for (const heading of headings) {
      while (stack.length && stack.at(-1).heading.level >= heading.level) stack.pop();
      const parent = stack.at(-1);
      if (parent) parent.fold.disabled = false;
      const row = node('div', '');
      row.className = 'chapter-row';
      row.style.paddingLeft = stack.length * 9 + 'px';
      const fold = node('button', '');
      fold.disabled = true;
      fold.setAttribute('aria-label', '展开或折叠 ' + heading.text);
      const item = { row, fold, parent, heading, folded: heading.level >= depth };
      fold.onclick = () => { item.folded = !item.folded; reveal(); };
      const link = node('a', heading.text);
      link.href = '#' + encodeURIComponent(heading.id);
      link.dataset.level = heading.level;
      link.dataset.anchor = heading.id;
      link.onclick = event => { event.preventDefault(); goToAnchor(heading.id, true); };
      const copy = node('button', '');
      copy.title = '复制章节链接';
      copy.setAttribute('aria-label', copy.title);
      copy.append(svgIcon('copy'));
      copy.onclick = async () => {
        const url = new URL(location.href);
        url.searchParams.set('doc', model.current.id);
        url.hash = encodeURIComponent(heading.id);
        try { await navigator.clipboard.writeText(url.href); toast('已复制章节链接'); }
        catch { toast('复制失败，请检查剪贴板权限'); }
      };
      row.append(fold, link, copy);
      toc.append(row);
      byId.set(heading.id, rows.length);
      rows.push(item);
      stack.push(item);
    }
    if (!rows.length) toc.append(node('p', '本篇没有章节标题'));
    levels.hidden = steps.hidden = rows.length < 2;
    update();
  }
  function update(heading) {
    if (!rows.length) return;
    if (pinned && Math.abs(pane.scrollTop - pinned.top) > 1) pinned = null;
    const index = byId.get(pinned?.id ?? heading?.id) ?? 0;
    if (index === current) return;
    rows[current]?.row.querySelector('a').classList.remove('active');
    current = index;
    rows[current].row.querySelector('a').classList.add('active');
    for (const row of rows) row.onPath = false;
    for (let item = rows[current]; item; item = item.parent) item.onPath = true;
    reveal();
    $('#chapter-index').textContent = index + 1 + ' / ' + rows.length;
    for (const [button, label, target] of [
      [$('#chapter-prev'), '‹ 上一节', rows[index - 1]], [$('#chapter-next'), '下一节 ›', rows[index + 1]]
    ]) {
      button.disabled = !target;
      button.title = target?.heading.text || '';
      const name = node('span', button.title);
      button.replaceChildren(...(button.id === 'chapter-prev' ? [label, name] : [name, label]));
      button.onclick = () => goToAnchor(target.heading.id, true);
    }
  }
  $('#chapter-index').onclick = () => panel().show('toc');

  const resultsPane = $('#search-pane');
  function results(start = Math.floor(Math.max(0, model.matchIndex) / 50) * 50) {
    if (resultsPane.hidden) {
      resultsPane.replaceChildren();
      return;
    }
    const { matches, matchIndex } = model;
    const end = Math.min(start + 50, matches.length);
    resultsPane.replaceChildren(node('strong', matches.length
      ? '搜索结果 · ' + (start + 1) + '–' + end + ' / ' + matches.length
      : $('#find-query').value.trim() ? '没有匹配结果' : '输入关键词查找正文'));
    if (matches.length === 3000) resultsPane.append(node('p', '已达 3000 条上限，请缩小搜索范围。'));
    const list = node('div', '');
    resultsPane.append(list);
    for (let i = start; i < end; i++) {
      const { section, context, offset, length } = matches[i];
      const hit = node('button', '');
      hit.setAttribute('aria-current', i === matchIndex);
      hit.append(node('small', (i + 1) + ' · ' + section), context.slice(0, offset),
        node('mark', context.slice(offset, offset + length)), context.slice(offset + length));
      hit.onclick = () => {
        if (innerWidth <= 950) panel().close();
        selectMatch(i);
      };
      list.append(hit);
    }
    if (matches.length > 50) {
      const footer = node('footer', '');
      for (const [label, next] of [['上一页', start - 50], ['下一页', start + 50]]) {
        const button = node('button', label);
        button.disabled = next < 0 || next >= matches.length;
        button.onclick = () => results(next);
        footer.append(button);
      }
      resultsPane.append(footer);
    }
    list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }
  return { render, update, results, pin: target => { pinned = { id: target.id, top: pane.scrollTop }; } };
}
