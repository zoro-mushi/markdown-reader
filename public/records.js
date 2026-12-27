import { rowsOf } from './learning-backup.js';

const $ = selector => document.querySelector(selector);
const kinds = { annotations: '标注', clozes: '挖空', bookmarks: '书签' };

function tablePreview(sample) {
  const table = document.createElement('table');
  table.className = 'record-table';
  table.createCaption().textContent = '当前首张表节选';
  for (const [index, cells] of sample.entries()) {
    const row = table.insertRow();
    for (const value of cells) {
      const cell = document.createElement(index ? 'td' : 'th');
      cell.textContent = value;
      row.append(cell);
    }
  }
  return table;
}

// Only the current file has a source preview. Never reconstruct the old text
// from a matching template or treat file contents as HTML.
function currentPreview({ markdown, title, shared, excerpt, table, sample }, prefix = '') {
  const box = document.createElement('section');
  box.className = 'record-preview';
  const text = document.createElement('div'), source = document.createElement('pre');
  const controls = document.createElement('div');
  source.textContent = markdown;
  source.hidden = true;
  for (const [index, label] of ['正文', 'Markdown'].entries()) {
    const button = document.createElement('button');
    button.textContent = label;
    button.setAttribute('aria-pressed', String(!index));
    button.onclick = () => {
      text.hidden = !!index;
      source.hidden = !index;
      for (const item of controls.children) item.setAttribute('aria-pressed', String(item === button));
    };
    controls.append(button);
  }
  if (title) {
    const heading = document.createElement('div');
    heading.textContent = title;
    text.append(heading);
  }
  if (shared && shared !== excerpt) {
    const hint = document.createElement('blockquote');
    hint.textContent = '共用说明　' + shared;
    text.append(hint);
  }
  const quote = document.createElement('mark');
  quote.textContent = prefix + (excerpt || '空文档');
  text.append(quote);
  if (table) text.append(tablePreview(sample));
  box.append(controls, text, source);
  return box;
}

function describe(id) {
  const labels = [], snapshot = [];
  let localQuote = '';
  try {
    for (const [kind, name] of Object.entries(kinds)) {
      const key = 'moye_' + kind + ':' + id;
      const raw = localStorage.getItem(key);
      snapshot.push(raw);
      const { rows } = rowsOf(key, JSON.parse(raw ?? '[]'));
      if (rows.length) labels.push(name + ' ' + rows.length);
      localQuote ||= rows[0]?.quote;
    }
    const favorites = rowsOf('moye_favorites', JSON.parse(localStorage.getItem('moye_favorites') ?? '[]'));
    const favorite = favorites.rows.includes(id);
    snapshot.push(favorite);
    if (favorite) labels.push('已收藏');
  } catch {
    throw new Error('无法读取本浏览器的学习记录，已暂停关联。请检查存储权限和记录格式后重新核对。');
  }
  return { labels, localQuote, signature: JSON.stringify(snapshot) };
}

// Store fingerprints, not a second copy of notes. A changed key is always kept.
const cleanupKey = 'moye_history_cleanup_v1';
const shared = ['moye_favorites', 'moye_recent'];
async function fingerprint(raw) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}
async function cleanupPlan(entries) {
  const lists = shared.map(key => rowsOf(key, JSON.parse(localStorage.getItem(key) ?? '[]')).rows);
  const targets = await Promise.all(entries.map(async ({ id, path, stamp }) => {
    const keys = [];
    for (const kind of Object.keys(kinds)) {
      const raw = localStorage.getItem('moye_' + kind + ':' + id);
      if (raw !== null) keys.push([kind, await fingerprint(raw)]);
    }
    const membership = shared.filter((_, i) => lists[i].includes(id));
    return { id, path, stamp, keys, membership };
  }));
  return { operation: crypto.randomUUID(), targets, done: [], kept: [] };
}
function pendingCleanup() {
  return JSON.parse(localStorage.getItem(cleanupKey) ?? 'null');
}
async function clearLocal(job, removed) {
  const completed = new Set(job.done), kept = new Set(job.kept);
  for (const { id, keys, membership } of job.targets) {
    if (!removed.has(id) || completed.has(id)) continue;
    try {
      for (const [kind, expected] of keys) {
        if (!Object.hasOwn(kinds, kind)) throw new Error('无效的记录类型');
        const key = 'moye_' + kind + ':' + id;
        const raw = localStorage.getItem(key);
        if (raw === null) continue;
        if (await fingerprint(raw) !== expected || localStorage.getItem(key) !== raw) kept.add(id);
        else localStorage.removeItem(key);
      }
      for (const key of membership) {
        if (!shared.includes(key)) throw new Error('无效的列表');
        const raw = localStorage.getItem(key);
        const { rows } = rowsOf(key, JSON.parse(raw ?? '[]'));
        if (rows.includes(id)) localStorage.setItem(key, JSON.stringify(rows.filter(value => value !== id)));
      }
      completed.add(id);
    } catch { /* Leave this document pending, even if some keys succeeded. */ }
  }
  job.done = [...completed];
  job.kept = [...kept];
}
export function initRecords({ api, toast, element, confirmInApp, updateLibrary, model, openDocument, reload }) {
  const dialog = $('#records-dialog'), body = $('#records-body'), status = $('#records-status');
  const submit = $('#records-submit'), cancel = $('#records-cancel'), close = dialog.querySelector('.close-dialog');
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };

  function show(title, action, run) {
    $('#records-title').textContent = title;
    status.textContent = '';
    body.replaceChildren();
    submit.parentElement.querySelector('.separate')?.remove();
    dialog.classList.remove('identity');
    cancel.disabled = close.disabled = body.inert = false;
    submit.className = 'primary';
    submit.textContent = action;
    submit.disabled = false;
    cancel.textContent = '取消';
    submit.onclick = async function save(event) {
      const trigger = event.currentTarget;
      submit.disabled = cancel.disabled = close.disabled = body.inert = true;
      const separate = submit.parentElement.querySelector('.separate');
      if (separate) separate.disabled = true;
      status.className = '';
      status.textContent = '正在保存…';
      try {
        await run(trigger);
      } catch (error) {
        status.className = 'error';
        status.textContent = error.message;
        trigger.textContent = '重试' + trigger.textContent.replace(/^重试/, '');
      } finally {
        if (submit.onclick === save) submit.disabled = cancel.disabled = close.disabled = body.inert = false;
        if (separate) separate.disabled = false;
      }
    };
    dialog.showModal();
    cancel.focus();
  }
  function list(paths, title) {
    const details = element('details');
    const entries = element('div');
    for (const name of paths) entries.append(element('p', '', name));
    details.append(element('summary', '', title), entries);
    body.append(details);
  }
  async function remove(root, draftPath) {
    try {
      const { kept, lost, signature } = await api('roots/preview', { id: root.id });
      show('移除文档文件夹', '仅移除目录', async () => {
        const data = await api('roots/remove', { id: root.id, signature });
        dialog.close();
        await updateLibrary(data, [], lost.includes(draftPath) ? draftPath : undefined);
        toast('已移除“' + root.name + '”，阅读记录已保留。');
      });
      const count = kept.length + lost.length;
      body.append(element('p', '', root.path), element('h3', '', count + ' 篇已收录文档将受到影响'));
      if (count) {
        const meter = element('progress');
        meter.max = count;
        meter.value = kept.length;
        meter.setAttribute('aria-label', '仍可阅读的文档占比');
        body.append(meter);
      }
      for (const [title, hint, files] of [
        ['仍可阅读', '通过其他目录访问，文档 ID 不变', kept],
        ['暂时移出文档库', '重新添加原目录后可找回', lost]
      ]) {
        const row = element('div', 'record-row'), label = element('div', '', title);
        label.append(element('small', '', hint));
        row.append(label, element('strong', '', files.length + ' 篇'));
        body.append(row);
      }
      body.append(element('div', 'record-note', '保留进度、批注、高亮、挖空、书签和收藏。本地源文件不会删除。'));
      if (draftPath && lost.includes(draftPath)) {
        body.append(element('p', 'record-note', '移除后将关闭当前文档，放弃尚未应用的试排，并停止自动重试。'));
        submit.textContent = '放弃试排并移除目录';
      }
      if (count) list([...kept.map(p => '保留 · ' + p), ...lost.map(p => '移出 · ' + p)], '查看受影响的文档');
    } catch (error) { toast(error.message); }
  }

  async function review(item, draw, selected = item.candidates?.[0], notice = '') {
    const held = !!item.active, returned = item.returned?.id;
    const candidate = held ? item.active : selected.id;
    const ids = [item.id, candidate];
    if (returned) ids.push(returned);
    const location = '扫描详情 → 保留的记录';
    let action = held ? (returned ? 'split' : 'switch') : 'link';
    let stamp, records, preview;

    show('核对阅读记录', '重新核对', () => review(item, draw, selected));
    const retry = submit.onclick;
    submit.disabled = true;
    status.textContent = '正在读取…';
    try {
      const [data, result] = await Promise.all([api('documents/records', { ids }),
        held ? {} : api('documents/excerpt', { id: candidate, previousId: item.id })]);
      if (!dialog.open || submit.onclick !== retry) return;
      stamp = data.stamp;
      preview = result;
      records = data.records.map(record => ({ ...record, ...describe(record.id) }));
    } catch (error) {
      if (submit.onclick !== retry) return;
      status.className = 'error';
      status.textContent = error.message;
      submit.disabled = false;
      return;
    }
    const [old, current, temporary] = records;
    const { table, templateOnly } = preview;
    const template = table || templateOnly || preview.legacy;
    const progress = r => r.ratio == null ? '无阅读进度' : Math.round(r.ratio * 100) + '%';
    const brief = r => [progress(r), ...r.labels].join(' · ');
    function sheet(record, title, path, quote) {
      const card = element('section', 'identity-sheet'), bar = element('progress');
      bar.max = 1;
      bar.value = record.ratio ?? 0;
      bar.setAttribute('aria-label', title + '进度');
      card.append(element('b', '', title), element('small', '', path),
        element('strong', '', progress(record)), bar,
        element('div', '', record.labels.join(' · ') || '本浏览器无学习记录'));
      if (quote) card.append(element('blockquote', '', quote));
      return card;
    }
    async function save() {
      if (action !== 'separate') {
        const message = action === 'split'
          ? '按上方路径分别恢复两组记录。原稿重现后的临时记录也会单独保留。'
          : '当前文件将使用 ' + brief(old) + '。原先使用的 ' + brief(current) + ' 可从「' + location + '」切换回来。';
        if (!await confirmInApp(message + ' 不会合并或删除任何记录。', {
          title: action === 'split' ? '分别恢复到两篇文档？' : '切换当前阅读记录？',
          confirmText: action === 'split' ? '分别恢复' : '确认关联'
        })) { status.textContent = ''; return; }
      }
      if (records.some(r => describe(r.id).signature !== r.signature)) {
        return review(item, draw, selected, '本浏览器记录已变化，请重新核对。');
      }
      let data;
      try {
        data = await api('documents/associate', { id: item.id, candidate, returned, action, stamp,
          revision: held ? item.revision : selected.revision });
      } catch (error) {
        if (!error.message.includes('已变化')) throw error;
        return review(item, draw, selected, error.message);
      }
      dialog.close();
      await updateLibrary(data, ids);
      draw();
      toast((action === 'split' ? '已分别恢复。' : action === 'separate' ? '已分开保留。' : '已切换记录。') +
        '可从「' + location + '」查看。');
    }

    function render(conflict) {
      show(held ? (returned ? '原文件重新出现' : '保留的记录') : template ? '要沿用原文档的阅读记录吗？' :
        conflict ? '候选文档已有阅读记录' : '这是原来的文档吗？',
        held ? (returned ? '分别恢复' : '切换记录') : conflict ? '保持独立' : '是同一篇', trigger => {
          if (template) action = trigger === submit ? 'separate' : 'link';
          if (!held && !template && !conflict && action === 'link' && (current.ratio != null || current.labels.length)) {
            return render(true);
          }
          return save();
        });
      dialog.classList.add('identity');
      if (notice) body.append(element('p', 'record-note', notice));
      const pair = element('div', 'identity-pair');
      if (held) {
        body.append(element('p', '', returned ? '文件标识与原稿一致。分别恢复后' : '当前文件　' + item.currentPath), pair);
        if (returned) {
          const [a, b] = item.originalId === old.id ? [old, current] : [current, old];
          pair.append(sheet(a, '放回原稿', item.returned.path), sheet(b, '放回当前文件', item.currentPath));
          body.append(element('p', '', '原稿重现后的临时记录将单独保留 · ' + brief(temporary)));
        } else {
          pair.append(sheet(current, '正在使用', item.currentPath), sheet(old, '可恢复', item.path));
        }
        body.append(element('p', 'record-note', '后续编辑跟随各自的记录，源文件不改动。'));
        return;
      }
      if (!conflict && item.candidates.length > 1) {
        const picker = element('select');
        picker.setAttribute('aria-label', '选择候选文档');
        for (const file of item.candidates) picker.add(new Option(file.path, file.id, false, file === selected));
        picker.onchange = () => review(item, draw, item.candidates[picker.selectedIndex]);
        body.append(picker);
      }
      if (item.more) body.append(element('p', '', '相同内容的候选仅展示前 20 篇，可调整扫描范围。'));
      const quote = (old.quote || old.localQuote || '').slice(0, 120);
      pair.append(sheet(old, '原文档记录', item.path, !conflict && (quote || '没有可用的旧记录摘录')),
        sheet(current, '当前文件', selected.path));
      if (!conflict) pair.lastElementChild.append(currentPreview(preview));
      if (table) {
        body.append(element('p', 'record-note', table + ' 新文件默认独立打开。'));
      }
      else if (preview.legacy) body.append(element('p', 'record-note', '旧摘要不足以判断是否为原稿。当前文件已独立打开，请核对实际内容。'));
      else if (templateOnly) body.append(element('p', 'record-note', '旧正文仅识别到填写说明或占位内容。当前文件独立打开，请核对实际填写内容。'));
      else if (!conflict) body.append(element('p', 'record-note', selected.sameContent
        ? '内容摘要相同，文件标识不同。请核对后决定是否关联。'
        : '文件标识已变化。相同的标题、填写说明或页脚不足以确认是同一篇，当前文件已独立打开。'));
      body.append(pair);
      function choice(text, value, checked) {
        const label = element('label', 'record-row'), radio = element('input');
        radio.type = 'radio';
        radio.name = 'identity';
        radio.checked = checked;
        radio.onchange = () => {
          action = value;
          submit.disabled = false;
          submit.textContent = text;
        };
        label.append(radio, text);
        body.append(label);
      }
      if (template) {
        cancel.textContent = '稍后核对';
        submit.textContent = '分别保留';
        const link = element('button', 'separate', '是同一篇…');
        link.onclick = submit.onclick;
        submit.before(link);
        const details = element('details');
        details.append(element('summary', '', '为什么要分别保留？'),
          element('small', '', '文件标识已变化。引用、列表和强调只改变排版，共用说明或固定指标不足以确认关联。请核对实际填写内容。'));
        body.append(details);
      } else if (conflict) {
        action = 'separate';
        choice('保持独立', 'separate', true);
        choice('改用原记录', 'link', false);
      } else {
        cancel.textContent = '暂不关联';
        const details = element('details');
        details.append(element('summary', '', '查看判断依据'),
          element('small', '', selected.sameContent ? '内容摘要相同，文件标识不同。' :
            '路径相同，文件标识已变。原文与当前文件的正文连续性不足，不能仅凭路径判断。'));
        body.append(details);
        const separate = element('button', 'separate', '按新文档保留');
        separate.onclick = () => {
          action = 'separate';
          submit.textContent = '按新文档保留';
          submit.disabled = false;
          submit.click();
        };
        submit.before(separate);
      }
      body.append(element('small', '', (conflict || template ? '保持独立时当前文件使用自己的记录。' :
        '暂不关联会保留待确认项。按新文档保留后，') + '另一组可从「' + location + '」找回。'));
    }
    render(false);
  }

  // Review the entire group before selecting a destination. Re-read the
  // browser keys after confirmation; only the server stamp travels back.
  async function recover(group, draw, selection = {}, notice = '') {
    const request = { group, ...selection };
    const again = () => recover(group, draw, selection);
    const back = () => recover(group, draw);
    show('保留的记录', '重新读取', again);
    const ticket = submit.onclick;
    submit.disabled = true;
    status.textContent = '正在核对各组记录…';
    try {
      const { records, moves, stamp } = await api('documents/recovery', request);
      if (!dialog.open || submit.onclick !== ticket) return;
      const map = new Map();
      for (const [index, record] of records.entries()) {
        const label = index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
        map.set(record.id, { ...record, ...describe(record.id), label: '记录 ' + label });
      }
      const summary = r => r.label + '　' + (r.ratio == null ? '未读' : Math.round(r.ratio * 100) + '%');
      function entry(r, state, path) {
        const row = element('div', 'record-row recovery-row');
        const details = element('div');
        details.append(element('b', '', summary(r)), element('span', 'record-state', state),
          element('small', '', (r.quote || r.localQuote || '没有可用的旧摘录').slice(0, 120)),
          element('small', '', r.labels.join(' · ') || '本浏览器无学习记录'),
          element('small', '', '原路径　' + r.path));
        if (path) details.append(element('small', '', '目标　' + path));
        row.append(details);
        body.append(row);
        return row;
      }
      function button(parent, text, onclick) {
        const control = element('button', '', text);
        control.onclick = onclick;
        parent.append(control);
      }
      function heading(title, label, action) {
        show(title, label, action);
        dialog.classList.add('identity');
        if (notice) body.append(element('p', 'record-note', notice));
      }
      if (!moves.length) {
        const returned = records.some(r => r.returned);
        heading('保留的记录', '完成', () => dialog.close());
        body.append(element('p', 'record-note', records.some(r => r.currentPath)
          ? '切换后每组记录仍可找回，后续编辑跟随各自的记录。'
          : '当前文件已移走。仍可查看记录，或选择其他已收录文件作为目标。'));
        if (returned) button(body, '核对并分别恢复', () => recover(group, draw, { restore: true }));
        const targets = records.filter(r => r.currentPath);
        const pending = records.filter(r => r.unresolved);
        if (pending.length) body.append(element('p', '', records.length + ' 组记录 · ' + pending.length +
          ' 组待核对。处理一组后，其他记录仍可单独核对。'));
        for (const r of map.values()) {
          const state = r.currentPath ? '使用中' : r.unresolved ? '待核对' : '已保留';
          const row = entry(r, r.temporary ? '临时 · ' + state : state, r.currentPath);
          if (r.currentPath) {
            button(row, '查看正文', () => {
              dialog.close();
              $('#scan-dialog').close();
              openDocument(r.id);
            });
          } else if (r.unresolved && targets.length === 1) {
            button(row, '核对', () => recover(group, draw, { id: r.id, candidate: targets[0].id }));
          } else {
            button(row, '选择目标', () => {
              heading('选择恢复目标', '核对切换', () =>
                recover(group, draw, { id: r.id, candidate: picker.value }));
              entry(r, '待恢复');
              const picker = element('select', 'recovery-target');
              picker.setAttribute('aria-label', '目标文件');
              const files = model.files.filter(file => !model.reservedTargets.has(file.id) || map.has(file.id));
              files.sort((a, b) => Number(map.has(b.id)) - Number(map.has(a.id)));
              for (const file of files) picker.add(new Option(file.path, file.id));
              body.append(element('p', '', '恢复到已收录的文件'), picker);
              if (!files.length) {
                submit.disabled = true;
                body.append(element('p', '', '暂无可用目标，请先添加文件夹。'));
              }
              button(body, '返回记录列表', back);
            });
          }
        }
        return;
      }
      const preview = selection.restore ? null : await api('documents/excerpt', { id: selection.candidate, previousId: selection.id });
      if (!dialog.open || submit.onclick !== ticket) return;
      const owners = new Set(moves.map(move => move.owner));
      const paths = moves.map(move => map.get(move.target).currentPath);
      const reviewPending = map.get(selection.id)?.unresolved && map.get(selection.candidate)?.inGroup;
      let separate = !!reviewPending;
      heading(selection.restore ? '分别恢复到原稿？' : reviewPending ? '核对阅读记录' : '确认切换记录？',
        selection.restore ? '确认分别恢复' : reviewPending ? '确认独立保留' : '确认切换', async () => {
          if (reviewPending && !separate && !await confirmInApp('当前文件将使用 ' + summary(map.get(selection.id)) +
            '。原先的记录仍可在扫描详情查看。', { title: '确认切换阅读记录？', confirmText: '确认切换' })) {
            status.textContent = '';
            return;
          }
          if ([...map.values()].some(r => describe(r.id).signature !== r.signature)) {
            return recover(group, draw, selection, '另一窗口的学习记录已变化，请重新核对。');
          }
          let data;
          try {
            data = await api('documents/recover', { ...request, stamp, separate });
          } catch (error) {
            if (!error.message.includes('已变化')) throw error;
            return recover(group, draw, {}, '文件或记录已变化，请重新核对。');
          }
          await updateLibrary(data, [...map.keys()]);
          draw();
          return recover(group, draw, {}, selection.restore ? '已分别恢复，各组记录均已保留。' :
            separate ? '已独立保留，当前记录未变。' : '已切换记录，其他记录均已保留。');
        });
      if (preview?.table) body.append(element('p', 'record-note', preview.table));
      if (preview) body.append(currentPreview(preview, '目标正文　'));
      for (const [i, move] of moves.entries()) {
        entry(map.get(move.owner), reviewPending ? '待核对' : '将使用', paths[i]);
        if (!owners.has(move.target)) entry(map.get(move.target), reviewPending ? '使用中' : '转为保留', paths[i]);
      }
      if (reviewPending) {
        for (const [keep, text] of [[true, '按新文档独立保留'], [false, '是同一篇，改用原记录']]) {
          const label = element('label', 'record-row'), radio = element('input');
          radio.type = 'radio';
          radio.name = 'group-choice';
          radio.checked = keep;
          radio.onchange = () => {
            separate = keep;
            submit.textContent = keep ? '确认独立保留' : '下一步';
          };
          label.append(radio, text);
          body.append(label);
        }
      }
      body.append(element('p', 'record-note', '不会合并或删除记录，也不会修改源文件。可在「扫描详情 → 保留的记录」切换回来。'));
      button(body, reviewPending ? '暂不处理' : '返回记录列表', back);
    } catch (error) {
      if (submit.onclick !== ticket) return;
      status.className = 'error';
      status.textContent = error.message;
      submit.disabled = false;
    }
  }

  const history = $('#history-open');
  function historyLabel() {
    try {
      history.textContent = pendingCleanup() ? '继续上次清理 · 已移出文档库的记录' : '管理已移出文档库的记录';
    } catch { history.textContent = '无法读取清理进度 · 重试'; }
  }
  historyLabel();
  window.addEventListener('storage', event => { if (event.key === cleanupKey) historyLabel(); });

  function report(job, receipt, note = '') {
    const total = job.targets.length;
    const count = receipt?.removed.length;
    const finished = !!receipt && job.done.length === count;
    const title = finished ? '清理已结束' : receipt ? '本浏览器清理未完成' :
      receipt === null ? '文档库尚未清理' : '未收到清理结果';
    const action = finished ? '完成' : receipt ? '继续清理本浏览器' : receipt === null ? '重试清理' : '核实结果';
    show(title, action, () => finished ? dialog.close() : runCleanup(job, receipt === undefined ? 'verify' : receipt ? 'local' : 'retry'));
    cancel.textContent = finished ? '关闭' : '稍后继续';
    for (const [label, text, result] of [
      ['文档库（服务端）', '文档身份、阅读进度', receipt ? '已清理 ' + count + ' · 跳过 ' + (total - count) : receipt === null ? '未开始' : '待核实'],
      ['本浏览器', '标注、挖空、书签、收藏和最近阅读', receipt ? '已处理 ' + job.done.length + ' / ' + count : '等待文档库']
    ]) {
      const row = element('div', 'record-row'), name = element('div', '', label);
      name.append(element('small', '', text));
      row.append(name, element('b', '', result));
      body.append(row);
    }
    if (note) body.append(element('div', 'record-note', note));
    list(job.targets.map(({ id, path }) => {
      const state = !receipt ? '待处理' : !receipt.removed.includes(id) ? '已重新收录或记录变化，保留' :
        !job.done.includes(id) ? '待继续' : job.kept.includes(id) ? '已保留有变更的记录' : '已完成';
      return state + ' · ' + path;
    }), '查看确认范围 · ' + total + ' 篇');
    if (job.kept.length || count < total) body.querySelector('details').open = true;
    body.append(element('small', '', '只处理确认时的记录。重新收录、其他文档及后续变更均保留。'));
  }

  async function runCleanup(job, stage) {
    return navigator.locks.request(cleanupKey, async () => {
      const initial = stage === 'initial';
      const current = pendingCleanup();
      if (initial && !current) {
        localStorage.setItem(cleanupKey, JSON.stringify(job));
        historyLabel();
      } else if (initial || current?.operation !== job.operation) {
        throw new Error('清理任务已变化，请关闭后重新查看。');
      } else job = current;
      const request = { operation: job.operation, entries: job.targets.map(t => [t.id, t.stamp]) };
      let data;
      try {
        data = await api(stage === 'verify' || stage === 'local' ? 'history/status' : 'history/clear', request);
      } catch {
        return report(job, undefined, '连接或保存中断。请先核实服务端结果，本浏览器的剩余记录尚未清理。');
      }
      const receipt = data.receipt;
      await updateLibrary(data);
      if (!receipt) return report(job, null, '未查到完成记录。可按原范围重试，提交时会重新检查。');
      if (stage === 'verify' && receipt.removed.length) {
        return report(job, receipt, '已核实上次结果。只需继续处理本浏览器。');
      }
      await clearLocal(job, new Set(receipt.removed));
      reload();
      const finished = job.done.length === receipt.removed.length;
      if (finished) localStorage.removeItem(cleanupKey);
      else localStorage.setItem(cleanupKey, JSON.stringify(job));
      historyLabel();
      report(job, receipt, finished ? '清理已结束，源文件未改动。' : '本浏览器写入失败。请检查站点存储权限后继续。');
    });
  }
  history.onclick = async () => {
    try {
      const pending = pendingCleanup();
      if (pending) return report(pending, undefined, '已恢复上次确认的范围。请先核实结果。');
      const entries = await api('history/list', {});
      if (!entries.length) return toast('暂无已移出文档库的记录。');
      const selected = entries.slice(0, 500);
      show('已移出文档库的记录', '清理记录', async () => {
        const job = await cleanupPlan(selected);
        if (!await confirmInApp('将永久清理所列 ' + selected.length + ' 篇的文档身份、进度和当前浏览器的学习记录。重新添加也无法找回。源文件不受影响。', {
          title: '永久清理记录？', confirmText: '确认清理'
        })) { status.textContent = ''; return; }
        await runCleanup(job, 'initial');
      });
      submit.classList.add('danger');
      cancel.textContent = '保留记录';
      body.append(element('p', '', '仍被其他目录覆盖的文档不在范围内。建议先导出学习数据。'));
      list(selected.map(d => d.path), '本次清理 ' + selected.length + ' 篇，共 ' + entries.length + ' 篇');
      body.querySelector('details').open = true;
    } catch (error) { toast(error.message); }
  };
  return { remove, review, recover };
}
