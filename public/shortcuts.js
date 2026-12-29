export const GLOBAL_SHORTCUTS = [
  { id: 'commands', group: '通用与帮助', label: '快捷操作面板', mod: true, code: 'KeyK', keyLabel: 'K' },
  { id: 'find', group: '通用与帮助', label: '查找正文', mod: true, code: 'KeyF', keyLabel: 'F' },
  { id: 'shortcuts', group: '通用与帮助', label: '快捷键一览', mod: true, code: 'Slash', keyLabel: '/' },
  { id: 'open-editor', group: '文档与编辑', label: '用首选外部编辑器打开', mod: true, alt: true, code: 'KeyE', keyLabel: 'E' },
  { id: 'toggle-star', group: '文档与编辑', label: '收藏 / 取消收藏当前文档', mod: true, alt: true, code: 'KeyS', keyLabel: 'S' },
  { id: 'toggle-bookmarks', group: '文档与编辑', label: '文档书签面板', mod: true, alt: true, code: 'KeyB', keyLabel: 'B' },
  { id: 'toggle-library', group: '视图与排版', label: '展开 / 收起左侧文档库', mod: true, code: 'Backslash', keyLabel: '\\' },
  { id: 'toggle-outline', group: '视图与排版', label: '展开 / 收起右侧栏（目录）', mod: true, shift: true, code: 'Backslash', keyLabel: '\\' },
  { id: 'toggle-focus', group: '视图与排版', label: '进入 / 退出专注阅读', mod: true, alt: true, code: 'KeyF', keyLabel: 'F' },
  { id: 'toggle-type', group: '视图与排版', label: '阅读排版面板', mod: true, alt: true, code: 'KeyP', keyLabel: 'P' },
  { id: 'toggle-theme', group: '视图与排版', label: '切换浅色 / 深色主题', mod: true, alt: true, code: 'KeyT', keyLabel: 'T' },
  { id: 'prev-chapter', group: '章节导航', label: '上一节', alt: true, code: 'ArrowUp', keyLabel: '↑' },
  { id: 'next-chapter', group: '章节导航', label: '下一节', alt: true, code: 'ArrowDown', keyLabel: '↓' }
];

export const CONTEXT_SHORTCUTS = [
  { label: '分层退出（关闭弹窗 / 下拉菜单 / 查找栏 / 专注阅读）', keys: 'Esc' },
  { label: '正文查找中跳转下一处 / 上一处匹配', keys: 'Enter / Shift+Enter' },
  { label: '文件树键盘浏览、展开折叠与打开', keys: '↑ ↓ ← → / Home / End / Enter' },
  { label: '聚焦 Mermaid 图或图片查看器时缩放与重置', keys: '+ / − / 0 / 1' },
  { label: '聚焦侧栏分隔线或表格列宽手柄时调整宽度', keys: '← / →（Shift 大步） / Home / End / Enter' },
  { label: '关闭标签 / 打开标签管理菜单', keys: '鼠标中键 / 右键标签' }
];

const BY_ID = new Map(GLOBAL_SHORTCUTS.map(spec => [spec.id, spec]));
const KEY_FALLBACKS = {
  KeyK: 'k',
  KeyF: 'f',
  Slash: '/',
  KeyE: 'e',
  KeyS: 's',
  KeyB: 'b',
  Backslash: '\\',
  KeyP: 'p',
  KeyT: 't',
  ArrowUp: 'arrowup',
  ArrowDown: 'arrowdown'
};

export function formatShortcut(spec, isMac = false) {
  if (!spec) return '';
  if (isMac) {
    return `${spec.mod ? '⌘' : ''}${spec.alt ? '⌥' : ''}${spec.shift ? '⇧' : ''}${spec.keyLabel}`;
  }
  const parts = [];
  if (spec.mod) parts.push('Ctrl');
  if (spec.alt) parts.push('Alt');
  if (spec.shift) parts.push('Shift');
  parts.push(spec.keyLabel);
  return parts.join('+');
}

export function shortcutLabel(id, isMac = false) {
  return formatShortcut(BY_ID.get(id), isMac);
}

export function isEditableTarget(target) {
  if (!target) return false;
  if (target.isContentEditable) return true;
  return Boolean(typeof target.closest === 'function' && target.closest('input,textarea,select,[contenteditable]'));
}

export function matchGlobalShortcut(event) {
  if (!event || event.defaultPrevented || event.isComposing || isEditableTarget(event.target)) return null;
  const mod = Boolean(event.ctrlKey || event.metaKey);
  const alt = Boolean(event.altKey);
  const shift = Boolean(event.shiftKey);
  if (!mod && !alt) return null;
  for (const spec of GLOBAL_SHORTCUTS) {
    if (Boolean(spec.mod) !== mod || Boolean(spec.alt) !== alt || Boolean(spec.shift) !== shift) continue;
    const matchesKey = event.code
      ? event.code === spec.code
      : (typeof event.key === 'string' && event.key.toLowerCase() === KEY_FALLBACKS[spec.code]);
    if (matchesKey) return spec;
  }
  return null;
}

export function renderShortcutsDialog(container, isMac = false) {
  if (!container) return;
  container.replaceChildren();
  const groups = new Map();
  for (const spec of GLOBAL_SHORTCUTS) {
    if (!groups.has(spec.group)) groups.set(spec.group, []);
    groups.get(spec.group).push({ label: spec.label, keys: formatShortcut(spec, isMac) });
  }
  groups.set('情境操作与鼠标', CONTEXT_SHORTCUTS);
  for (const [title, items] of groups) {
    const section = document.createElement('section');
    section.className = 'shortcut-group';
    const heading = document.createElement('h3');
    heading.textContent = title;
    const list = document.createElement('dl');
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'shortcut-row';
      const dt = document.createElement('dt');
      dt.textContent = item.label;
      const dd = document.createElement('dd');
      const kbd = document.createElement('kbd');
      kbd.textContent = item.keys;
      dd.append(kbd);
      row.append(dt, dd);
      list.append(row);
    }
    section.append(heading, list);
    container.append(section);
  }
}
