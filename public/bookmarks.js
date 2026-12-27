const $ = selector => document.querySelector(selector);
const prefix = 'moye_bookmarks:';
function node(tag, text, className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}
function action(text, run, className) {
  const button = node('button', text, className);
  button.onclick = run;
  return button;
}
export function validBookmark(row) {
  return typeof row.name === 'string' && !!row.name.trim() && row.name.length <= 64 &&
    Number.isSafeInteger(row.index) && row.index >= 0 && row.quote.length <= 250 &&
    ['anchor', 'previous', 'next'].every(key => typeof row[key] === 'string' && row[key].length <= 500);
}

// A matching excerpt alone is not enough after a source edit. Distance is
// useful for scrolling, but must not decide which bookmark to move.
export function bookmarkMatch(row, texts, sections, fingerprint) {
  const candidates = [];
  if (row.fingerprint && row.fingerprint === fingerprint && texts[row.index] === row.quote) {
    return { index: row.index, candidates };
  }
  for (let i = 0; i < texts.length; i++) if (texts[i] === row.quote) candidates.push(i);
  const trusted = candidates.filter(i => {
    const sameSection = row.anchor && sections[i] === row.anchor;
    const before = row.previous && texts[i - 1] === row.previous;
    const after = row.next && texts[i + 1] === row.next;
    if (candidates.length === 1) return (before && after) || ((sameSection || (!row.anchor && !sections[i])) && (before || after));
    return (sameSection || (!row.anchor && !sections[i])) && (before || after) &&
      (!row.previous || before) && (!row.next || after);
  });
  return { index: trusted.length === 1 ? trusted[0] : -1, candidates };
}

export function initBookmarks({ article, pane, model, svgIcon, panel, toast, openDocument, confirmInApp, capturePosition, restorePosition }) {
  const box = $('#bookmarks-pane'), list = $('#bookmark-list'), pins = $('#bookmark-pins');
  const dialog = $('#bookmark-dialog'), input = $('#bookmark-name');
  const scope = [...$('#bookmark-scope').children];
  let blocks = [], texts = [], sections = [], all = false, repair, editing, frame;
  $('#bookmark-button').append(svgIcon('bookmark'));
  $('#all-bookmarks').prepend(svgIcon('bookmark'));
  $('#all-bookmarks').onclick = () => {
    panel().show('bookmarks');
    if (!box.hidden) scope[1].click();
  };

  function read(id) {
    const raw = localStorage.getItem(prefix + id);
    const rows = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(rows) || rows.some(row => !row?.id || typeof row.id !== 'string' ||
      typeof row.quote !== 'string' || !row.quote || !validBookmark(row)) ||
      new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('书签格式异常，原数据未改动');
    return { id, raw, rows };
  }
  function change(snapshot, id, row) {
    try {
      const key = prefix + snapshot.id;
      if (localStorage.getItem(key) !== snapshot.raw) throw new Error('书签已改变，请重新操作');
      const next = snapshot.rows.filter(item => item.id !== id);
      if (row) next.push(row);
      const raw = JSON.stringify(next);
      localStorage.setItem(key, raw);
      endReview(false);
      refresh();
      if (!row) toast('书签已移除', { text: '撤销', onClick: () =>
        change({ id: snapshot.id, raw, rows: next }, id, snapshot.rows.find(item => item.id === id)) });
      return true;
    } catch (error) { toast('未保存书签：' + error.message); return false; }
  }
  function indexDocument() {
    blocks = [...article.querySelectorAll('h1,h2,h3,h4,h5,h6,p[data-block],li[data-block],blockquote[data-block],pre[data-block],.code-block')]
      .filter(el => el.textContent.trim() && !el.closest('table,.diagram') &&
        !(el.matches('li') && el.querySelector(':scope > p[data-block]')));
    let heading = '';
    sections = blocks.map(block => {
      if (block.matches('h1,h2,h3,h4,h5,h6')) heading = block.id;
      return heading;
    });
    texts = blocks.map(el => (el.querySelector('code') && el.matches('.code-block') ? el.querySelector('code') : el)
      .textContent.trim().slice(0, 250));
  }
  function locationAt(index) {
    return { index, quote: texts[index], previous: texts[index - 1] || '', next: texts[index + 1] || '',
      anchor: sections[index], sectionName: sectionName(sections[index]), fingerprint: model.current.fingerprint };
  }
  const resolve = row => bookmarkMatch(row, texts, sections, model.current.fingerprint);
  const reviewBox = $('#bookmark-review'), controls = $('#bookmark-controls');
  const sectionName = anchor => model.current.headings.find(h => h.id === anchor)?.text || anchor || '正文';
  function endReview(restore = true) {
    if (!repair) return;
    article.querySelector('.bookmark-preview')?.classList.remove('bookmark-preview');
    if (restore) restorePosition(repair.position);
    repair = null;
  }
  function cancelReview() {
    if (!repair) return false;
    endReview();
    refresh();
    toast('已取消，书签位置未改变');
    return true;
  }
  function preview(index) {
    article.querySelector('.bookmark-preview')?.classList.remove('bookmark-preview');
    repair.selected = index;
    blocks[index].classList.add('bookmark-preview');
    pane.scrollTop += blocks[index].getBoundingClientRect().top - pane.getBoundingClientRect().top - 32;
    for (const button of reviewBox.querySelectorAll('[data-candidate]')) {
      const selected = Number(button.dataset.candidate) === index;
      button.setAttribute('aria-pressed', String(selected));
      button.querySelector('span').textContent = selected ? '预览中' : '预览';
    }
    $('#bookmark-confirm').disabled = false;
  }
  function confirmPosition() {
    const { snapshot, row, selected } = repair;
    if (selected == null || snapshot.id !== model.current?.id) return;
    const latest = model.files.find(file => file.id === snapshot.id);
    if (!latest || latest.revision !== model.current.revision) {
      cancelReview();
      return toast('源文档已变化，书签未移动。请等正文更新后重新核对。');
    }
    if (snapshot.rows.some(other => other.id !== row.id && resolve(other).index === selected)) {
      return toast('此处已有书签，请选择另一段');
    }
    if (change(snapshot, row.id, { ...row, ...locationAt(selected) })) {
      locate(selected);
      toast('书签已移至「' + sectionName(sections[selected]) + '」');
    }
  }
  function snippet(parent, row) {
    if (row.previous) parent.append(node('small', row.previous.slice(-100)));
    parent.append(node('strong', row.quote));
    if (row.next) parent.append(node('small', row.next.slice(0, 100)));
  }
  function drawReview() {
    const { row, candidates, manual, selected } = repair;
    const original = node('div', '', 'bookmark-original');
    original.append(node('small', '原书签 · ' + row.name + ' / ' + (row.sectionName || sectionName(row.anchor))));
    snippet(original, row);
    const only = candidates[0];
    const message = manual ? '点击正文段落左侧的定位图标，选择新的书签位置。'
      : candidates.length === 1 && !row.previous && !row.next ? '原书签没有保存前后文，请核对后再移动书签。'
      : candidates.length === 1 && row.anchor && row.anchor === sections[only] ? '同一章只剩一处相同摘录，但前后文不符。请核对后再移动书签。'
      : candidates.length === 1 ? '只找到一处相同摘录，章节和前后文无法充分核对。请核对后再移动书签。'
      : '找到 ' + candidates.length + ' 处相同摘录。预览不会改变原书签。';
    reviewBox.replaceChildren(original, node('p', message, 'record-note'));
    if (manual && !candidates.length) reviewBox.prepend(node('p', '原文已变更，未找到相同摘录。'));
    if (!manual) {
      for (const index of candidates) {
        const button = action('', () => preview(index), 'bookmark-option');
        button.dataset.candidate = index;
        button.setAttribute('aria-pressed', String(selected === index));
        const label = node('div', sectionName(sections[index]) + ' · 第 ' + (index + 1) + ' 段');
        label.append(node('span', selected === index ? '预览中' : '预览'));
        button.append(label);
        snippet(button, locationAt(index));
        reviewBox.append(button);
      }
    }
    const changeMode = action(manual ? '返回候选' : '手动定位', () => {
      article.querySelector('.bookmark-preview')?.classList.remove('bookmark-preview');
      repair.selected = null;
      repair.manual = !manual;
      restorePosition(repair.position);
      refresh();
    });
    changeMode.hidden = !candidates.length;
    const confirm = action('确认位置', confirmPosition, 'primary');
    confirm.id = 'bookmark-confirm';
    confirm.hidden = manual;
    confirm.disabled = selected == null;
    controls.replaceChildren(action('取消定位', cancelReview), changeMode, confirm);
  }
  function locate(index) {
    const target = blocks[index];
    if (!target) return;
    pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 32;
    target.classList.add('bookmark-target');
    setTimeout(() => target.classList.remove('bookmark-target'), 1800);
  }
  async function pin(index, snapshot, existing) {
    if (repair) {
      if (!repair.manual) return;
      if (existing && existing.id !== repair.row.id) return toast('此处已有书签，请选择另一段');
      preview(index);
      const pending = repair;
      const next = { ...pending.row, ...locationAt(index) };
      if (await confirmInApp('将「' + next.name + '」移到这里？\n' + next.quote,
        { title: '确认书签位置', confirmText: '确认位置' }) && pending === repair) {
        confirmPosition();
      }
      return;
    }
    edit(snapshot, existing || { ...locationAt(index), name: texts[index].slice(0, 24), id: crypto.randomUUID() });
  }
  function edit(snapshot, row) {
    editing = { snapshot, row };
    input.value = row.name;
    $('#bookmark-quote').textContent = row.quote;
    dialog.showModal();
    input.select();
  }
  $('#bookmark-form').onsubmit = event => {
    event.preventDefault();
    const { snapshot, row } = editing;
    if (!input.value.trim()) return toast('请输入书签名称');
    if (change(snapshot, row.id, { ...row, name: input.value.trim() })) dialog.close();
  };
  function place() {
    cancelAnimationFrame(frame);
    if (box.hidden) return;
    frame = requestAnimationFrame(() => {
      const top = pins.getBoundingClientRect().top;
      const offsets = blocks.map(el => el.getBoundingClientRect().top - top);
      [...pins.children].forEach((el, i) => el.style.top = offsets[i] + 'px');
    });
  }
  new ResizeObserver(place).observe(article);
  function refresh() {
    cancelAnimationFrame(frame);
    pins.replaceChildren();
    list.replaceChildren();
    reviewBox.hidden = controls.hidden = !repair;
    list.hidden = scope[0].parentElement.hidden = $('#bookmark-footer').hidden = !!repair;
    $('#bookmarks-pane > strong').textContent = repair ? (repair.manual ? '手动定位' : '核对书签位置') : '文档书签';
    if (box.hidden || !model.current) return;
    const current = model.current.id;
    const files = new Map(model.files.filter(f => f.id === current || !model.hiddenFiles.includes(f.id)).map(f => [f.id, f]));
    const entries = [];
    let snapshot;
    try {
      snapshot = read(current);
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const id = key.slice(prefix.length);
        if (!files.has(id)) continue;
        const source = id === current ? snapshot : read(id);
        if (source.rows.length) entries.push(source);
      }
    } catch (error) {
      $('#bookmark-add').disabled = true;
      list.textContent = '无法读取书签，请检查浏览器存储。' + error.message;
      return;
    }
    const positions = new Map(snapshot.rows.map(row => [row, resolve(row).index]));
    const at = new Map([...positions].map(([row, i]) => [i, row]));
    scope[0].textContent = '本文 ' + snapshot.rows.length;
    scope[1].textContent = '全部 ' + entries.reduce((n, e) => n + e.rows.length, 0);
    scope.forEach((button, i) => button.setAttribute('aria-pressed', all === !!i));
    pins.hidden = !!repair && !repair.manual;
    if (repair) {
      drawReview();
      reviewBox.parentElement.scrollTop = 0;
      if (!repair.manual) return;
    }
    blocks.forEach((block, i) => {
      const saved = at.get(i);
      const button = action('', () => pin(i, snapshot, saved), saved ? 'saved' : '');
      button.title = repair ? '定位到此段落' : saved ? saved.name : '添加段落书签';
      button.setAttribute('aria-label', button.title);
      button.append(svgIcon(repair ? 'locate' : 'bookmark'));
      pins.append(button);
    });
    place();
    if (repair) return;
    $('#bookmark-add').disabled = !blocks.length;
    $('#bookmark-add').onclick = () => {
      const top = pane.getBoundingClientRect().top;
      const i = blocks.findIndex(el => el.getBoundingClientRect().bottom > top + 20);
      const index = i < 0 ? blocks.length - 1 : i;
      pin(index, snapshot, at.get(index));
    };
    entries.sort((a, b) => Number(b.id === current) - Number(a.id === current));
    for (const source of entries) {
      const here = source.id === current;
      if (!here && !all) continue;
      list.append(node('h4', files.get(source.id).relativePath));
      const order = row => here ? positions.get(row) : row.index;
      for (const row of [...source.rows].sort((a,b) => order(a) - order(b))) {
        const index = order(row);
        const status = index < 0 ? '原位置待确认，书签未移动' : here && row.fingerprint !== model.current.fingerprint
          ? '已按原文找回' : '第 ' + (index + 1) + ' 段';
        const card = node('div', '', 'bookmark-card');
        const go = async () => {
          if (!here) {
            await openDocument(source.id);
            if (model.current?.id !== source.id) return;
            panel().show('bookmarks');
          }
          const match = resolve(row);
          if (match.index >= 0) return locate(match.index);
          repair = { snapshot: source, row, position: capturePosition(), candidates: match.candidates,
            manual: !match.candidates.length, selected: null };
          refresh();
        };
        card.append(node('small', status, index < 0 ? 'error' : ''), action(row.name, go, 'bookmark-title'),
          node('p', row.quote.slice(0, 96)), action(index < 0 ? '重新定位' : '跳到原文', go),
          action('重命名', () => edit(source, row)), action('移除', () => change(source, row.id, null)));
        list.append(card);
      }
    }
    if (!list.children.length) list.textContent = '点击段落左侧书签，或保存当前位置。';
  }
  scope.forEach((button, i) => button.onclick = () => { all = !!i; endReview(); refresh(); });
  window.addEventListener('storage', event => {
    if (!event.key || event.key.startsWith(prefix)) { endReview(); refresh(); }
  });
  return { indexDocument, refresh, cancelReview, reviewing: () => !!repair, layout(name) {
    box.hidden = name !== 'bookmarks';
    endReview();
    all = false;
    refresh();
  } };
}
