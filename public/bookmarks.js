import { positionIndex } from './reading-position.js';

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

export function initBookmarks({ article, pane, model, svgIcon, panel, toast, openDocument, confirmInApp }) {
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
      repair = null;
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
      anchor: sections[index], fingerprint: model.current.fingerprint };
  }
  function resolve(row) {
    const index = positionIndex(texts, row, sections);
    if (index < 0 || row.fingerprint === model.current.fingerprint) return index;
    // Never silently pick between repeated excerpts after an edit without a unique context.
    const candidates = texts.flatMap((text, i) => text === row.quote ? [i] : []);
    if (candidates.length === 1) return index;
    const score = i => Number(!!row.anchor && sections[i] === row.anchor) * 3 +
      Number(!!row.previous && texts[i - 1] === row.previous) + Number(!!row.next && texts[i + 1] === row.next);
    return candidates.some(i => i !== index && score(i) >= score(index)) ? -1 : index;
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
      if (existing && existing.id !== repair.row.id) return toast('此处已有书签，请选择另一段');
      const pending = repair;
      const next = { ...pending.row, ...locationAt(index) };
      if (await confirmInApp('将「' + next.name + '」移到这里？\n' + next.quote,
        { title: '确认书签位置', confirmText: '确认位置' }) && pending === repair) {
        if (change(pending.snapshot, next.id, next)) locate(index);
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
    const positions = new Map(snapshot.rows.map(row => [row, resolve(row)]));
    const at = new Map([...positions].map(([row, i]) => [i, row]));
    scope[0].textContent = '本文 ' + snapshot.rows.length;
    scope[1].textContent = '全部 ' + entries.reduce((n, e) => n + e.rows.length, 0);
    scope.forEach((button, i) => button.setAttribute('aria-pressed', all === !!i));
    if (repair) {
      list.append(node('p', '点击段落左侧图标，为「' + repair.row.name + '」选择新位置。'),
        action('取消定位', () => { repair = null; refresh(); }));
      list.parentElement.scrollTop = 0;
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
        const status = index < 0 ? '原文已变更，需重新定位' : here && row.fingerprint !== model.current.fingerprint
          ? '已按原文找回' : '第 ' + (index + 1) + ' 段';
        const card = node('div', '', 'bookmark-card');
        const go = async () => {
          if (!here) {
            await openDocument(source.id);
            if (model.current?.id !== source.id) return;
            panel().show('bookmarks');
          }
          const resolved = resolve(row);
          if (resolved < 0) { repair = { snapshot: source, row }; refresh(); }
          else locate(resolved);
        };
        card.append(node('small', status, index < 0 ? 'error' : ''), action(row.name, go, 'bookmark-title'),
          node('p', row.quote.slice(0, 96)), action(index < 0 ? '重新定位' : '跳到原文', go),
          action('重命名', () => edit(source, row)), action('移除', () => change(source, row.id, null)));
        list.append(card);
      }
    }
    if (!list.children.length) list.textContent = '点击段落左侧书签，或保存当前位置。';
  }
  scope.forEach((button, i) => button.onclick = () => { all = !!i; repair = null; refresh(); });
  window.addEventListener('storage', event => {
    if (!event.key || event.key.startsWith(prefix)) { repair = null; refresh(); }
  });
  return { indexDocument, refresh, layout(name) {
    box.hidden = name !== 'bookmarks';
    repair = null;
    all = false;
    refresh();
  } };
}
