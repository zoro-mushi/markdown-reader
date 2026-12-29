import { initBookmarks } from './bookmarks.js';

const $ = selector => document.querySelector(selector);
const presets = [
  { font: 'sans', size: 18, height: 1.95, gap: 18 },
  { font: 'song', size: 20, height: 2.1, gap: 24 },
  { font: 'sans', size: 16, height: 1.65, gap: 12 }
];
const defaultWidth = { widthMode: 'auto', width: 1480 };
const fonts = { sans: '"Microsoft YaHei", sans-serif', song: 'SimSun, "Songti SC", serif', kai: 'KaiTi, STKaiti, serif' };

export function initWorkspace(options) {
  const { model, svgIcon, panel, capturePosition, restorePosition, updateProgress, saveLayout, toast } = options;
  const bookmarks = initBookmarks(options);
  const page = $('#document-view');
  const type = $('#type-pane');
  const apply = $('#type-apply'), cancel = $('#type-cancel'), hint = $('#type-hint');
  let draft, baseline, pending, failure, updated, conflict;
  const fields = ['size', 'font', 'height', 'gap', 'width', 'widthMode'];
  function currentLayout() {
    const { fontSize, layout } = model.preferences;
    return { ...presets[0], ...defaultWidth, ...layout, size: fontSize,
      widthMode: layout ? layout.widthMode ?? 'fixed' : 'auto' };
  }
  function differs(a, b) {
    return fields.some(k => a[k] !== b[k]);
  }
  function status() {
    if (!draft) return;
    const saved = currentLayout();
    const changed = differs(saved, draft);
    const font = { sans: '黑体', song: '宋体', kai: '楷体' };
    const width = { auto: '自适应', fill: '铺满', fixed: '固定上限 ' + saved.width + ' px' };
    $('#type-saved').textContent = '已保存　' + [font[saved.font], saved.size + ' px', saved.height + ' 倍', saved.gap + ' px', width[saved.widthMode]].join(' · ');
    $('#size-conflict').hidden = !conflict;
    $('#size-adopt').textContent = '采用 ' + saved.size + ' px';
    $('#size-keep').textContent = '保留 ' + draft.size + ' px 试排';
    cancel.disabled = !!pending;
    apply.disabled = model.detachedDraft || !!pending || conflict || (!changed && !!model.preferences.layout && !failure);
    apply.textContent = pending ? '正在保存…' : failure ? '重试保存' : '应用排版';
    hint.classList.toggle('type-error', !!failure || conflict);
    const text = pending ? (differs(pending, draft) ? '正在保存上次提交的排版，新调整仍在试排。' : '正在保存排版…')
      : conflict ? '另一窗口已将字号改为 ' + saved.size + ' px。请选择要保留的字号。'
      : failure || (changed ? '正在试排。取消可恢复已保存的设置。' : '调整后可实时预览，点击应用排版保存。');
    hint.textContent = (updated ? '源文已更新，试排和阅读位置已保留。' : '') + text;
  }
  function paint(value) {
    // Missing layout means the original adaptive width and inherited fonts.
    for (const [key, v] of Object.entries({
      '--body-size': value ? value.size + 'px' : '',
      '--reading-font': fonts[value?.font] || '',
      '--paragraph-gap': value ? value.gap + 'px' : '',
      '--line-height': value?.height || '',
      '--reading-width': value ? value.width + 'px' : ''
    })) page.style.setProperty(key, v);
    page.dataset.widthMode = value ? value.widthMode ?? 'fixed' : 'auto';
    page.classList.toggle('custom-type', !!value);
  }
  function syncType() {
    const { layout, fontSize } = model.preferences;
    paint(draft || (layout && { ...layout, size: fontSize }));
  }
  function syncSaved(submitted) {
    if (!draft) return;
    const latest = currentLayout();
    const previous = submitted || baseline;
    if (submitted || draft.size === latest.size) conflict = false;
    else if (draft.size !== previous.size && previous.size !== latest.size) conflict = true;
    for (const key of fields) {
      if (draft[key] === previous[key]) draft[key] = latest[key];
    }
    baseline = latest;
    preview({}, true);
  }
  $('#size-adopt').onclick = () => preview({ size: baseline.size });
  $('#size-keep').onclick = () => { conflict = false; failure = null; status(); };
  function preview(patch, syncing = false) {
    const position = capturePosition();
    Object.assign(draft, patch);
    if (!syncing) failure = null;
    if (draft.size === baseline.size) conflict = false;
    status();
    const selected = presets.findIndex(preset => Object.keys(preset).every(key => preset[key] === draft[key]));
    $('#preset-label').textContent = selected < 0 ? '自定义' : '实时预览';
    [...$('#presets').children].forEach((b, i) => b.setAttribute('aria-pressed', i === selected));
    [...$('#fonts').children].forEach((b, i) => b.setAttribute('aria-pressed', Object.keys(fonts)[i] === draft.font));
    for (const input of $('#type-ranges').querySelectorAll('input')) {
      input.value = draft[input.name];
      input.previousElementSibling.textContent = input.value + input.dataset.unit;
    }
    for (const button of $('#width-modes').children) {
      button.setAttribute('aria-pressed', button.dataset.width === draft.widthMode);
    }
    $('#type-ranges [name=width]').parentElement.hidden = draft.widthMode !== 'fixed';
    paint(draft);
    if (position) { restorePosition(position); updateProgress(); }
  }
  new ResizeObserver(() => {
    $('#actual-width').textContent = page.clientWidth + ' px';
  }).observe(page);
  for (const button of $('#width-modes').children) {
    button.onclick = () => preview({ widthMode: button.dataset.width });
  }
  $('#type-button').append(svgIcon('typography'));
  $('#more-type').onclick = () => { $('#appearance-dialog').close(); panel().show('type'); };
  [...$('#presets').children].forEach((b, i) => b.onclick = () => preview(presets[i]));
  [...$('#fonts').children].forEach((b, i) => b.onclick = () => preview({ font: Object.keys(fonts)[i] }));
  for (const [key, name, min, max, step, unit] of [
    ['size', '字号', 16, 24, 1, ' px'], ['height', '行距', 1.4, 2.4, 0.05, ' 倍'],
    ['gap', '段距', 6, 32, 2, ' px'], ['width', '页面最大宽度', 640, 3840, 20, ' px']
  ]) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    Object.assign(input, { name: key, type: 'range', min, max, step });
    input.setAttribute('aria-label', name);
    input.dataset.unit = unit;
    input.oninput = () => preview({ [key]: input.valueAsNumber });
    label.append(name, document.createElement('output'), input);
    if (key === 'width') $('#type-ranges').append($('#page-width'));
    $('#type-ranges').append(label);
  }
  $('#type-reset').onclick = () => preview({ ...presets[0], ...defaultWidth });
  function closeType() {
    if (panel().closeTransient) panel().closeTransient('type');
    else if (innerWidth <= 950) panel().close();
    else panel().show('toc');
  }
  cancel.onclick = closeType;
  apply.onclick = async () => {
    if (!draft || pending || conflict || model.detachedDraft) return;
    const editing = draft;
    const submitted = pending = { ...draft };
    const layout = {};
    for (const key of fields) {
      if (key !== 'size' && submitted[key] !== baseline[key]) layout[key] = submitted[key];
    }
    const changes = { layout };
    if (submitted.size !== baseline.size) changes.fontSize = submitted.size;
    failure = null;
    status();
    try {
      await saveLayout(changes, baseline.size, submitted);
    } catch (error) {
      failure = '保存失败，试排已保留。' + error.message;
    } finally {
      pending = null;
      if (model.detachedDraft) panel().syncDraft();
    }
    if (editing !== draft) return;
    status();
    if (failure || conflict) return;
    if (differs(draft, baseline)) return toast('已保存上次提交的排版，新调整尚未应用。');
    if (model.detachedDraft) return toast('排版已保存，原目录已移除。');
    closeType();
    toast('排版已保存');
  };
  function layout(name) {
    type.hidden = name !== 'type';
    if (!type.hidden && !draft) {
      updated = false;
      conflict = false;
      baseline = currentLayout();
      draft = { ...baseline };
      preview({});
    } else if (type.hidden && draft) {
      draft = null;
      syncType();
    }
    bookmarks.layout(name);
  }
  function recoverLayout(values) {
    if (!model.current) return;
    panel().show('type');
    preview({ ...values.layout, size: values.fontSize ?? baseline.size });
    failure = '未能确认刷新前的保存，已保留试排。请核对后重试。';
    status();
  }
  return { layout, syncType, syncSaved, status, indexDocument: bookmarks.indexDocument, refresh: bookmarks.refresh,
    cancelReview: bookmarks.cancelReview, reviewing: bookmarks.reviewing, resetView: bookmarks.resetView, recoverLayout,
    saving: () => !!pending, editingType: () => !!draft,
    hasTypeChanges: () => draft && differs(draft, currentLayout()),
    sourceUpdated() { updated = true; status(); }
  };
}
