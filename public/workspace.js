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
  const { model, svgIcon, panel, capturePosition, restorePosition, updateProgress, updatePreferences } = options;
  const bookmarks = initBookmarks(options);
  const page = $('#document-view');
  const type = $('#type-pane');
  let draft;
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
  function preview(patch) {
    const position = capturePosition();
    Object.assign(draft, patch);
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
  $('#type-button').append(svgIcon('sliders'));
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
  $('#type-apply').onclick = () => {
    const { size, ...layout } = draft;
    updatePreferences({ fontSize: size, layout });
    if (innerWidth <= 950) panel().close();
    else panel().show('toc');
  };
  function layout(name) {
    type.hidden = name !== 'type';
    if (!type.hidden) {
      const { fontSize, layout } = model.preferences;
      draft = { ...presets[0], ...defaultWidth, ...layout, size: fontSize,
        widthMode: layout ? layout.widthMode ?? 'fixed' : 'auto' };
      $('#type-hint').textContent = (layout ? '' : '沿用原字号 ' + fontSize + ' px。') +
        '铺满会跟随两侧栏自动调整，保留页边距。关闭面板可取消试排。';
      preview({});
    } else if (draft) {
      draft = null;
      syncType();
    }
    bookmarks.layout(name);
  }
  return { layout, syncType, indexDocument: bookmarks.indexDocument, refresh: bookmarks.refresh };
}
