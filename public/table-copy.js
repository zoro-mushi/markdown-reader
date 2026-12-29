import { copyFeedback } from './copy-feedback.js';
import { bindCopyMenu, closeCopyMenu } from './copy-menu.js';
import { tableImage } from './table-image.js';
import { formulaMarkdown } from './formula-copy.js';
import { initTableResize, getTableColWidths } from './table-resize.js';

export function markdownTable(rows, align) {
  const divider = { left: ':---', right: '---:', center: ':---:' };
  const lines = rows.map(row => row.map(value => value.replaceAll('|', '\\|')));
  lines.splice(1, 0, align.map(key => divider[key] || '---'));
  return lines.map(row => '| ' + row.join(' | ') + ' |').join('\n');
}

function cellText(cell) {
  const copy = cell.cloneNode(true);
  for (const gap of copy.querySelectorAll('.cloze-gap')) {
    gap.replaceWith(gap.classList.contains('cloze-gap-continuation') ? '' : '____');
  }
  for (const node of copy.querySelectorAll('button,[hidden],.table-col-resizer,.table-resize-guide')) node.remove();
  for (const formula of copy.querySelectorAll('.katex,.katex-error')) formula.replaceWith(formulaMarkdown(formula));
  for (const image of copy.querySelectorAll('img')) image.replaceWith(image.alt);
  for (const br of copy.querySelectorAll('br')) br.replaceWith(' ');
  return copy.textContent.replace(/[\r\n\t]+/g, ' ').trim();
}

async function copyTable(table, format, index) {
  if (format === '行') return navigator.clipboard.writeText(Array.from(table.rows[index].cells, cellText).join('\t'));
  if (format === '列') return navigator.clipboard.writeText(Array.from(table.rows, row => cellText(row.cells[index])).join('\n'));
  const rows = Array.from(table.rows, row => Array.from(row.cells, cellText));
  const align = Array.from(table.rows[0].cells, cell => cell.style.textAlign);
  if (format === 'PNG') {
    const customWidths = getTableColWidths(table);
    const fontSize = parseFloat(getComputedStyle(table).fontSize) || 16;
    const fontScale = customWidths ? 16 / fontSize : 1;
    return navigator.clipboard.write([new ClipboardItem({ 'image/png': tableImage(rows, align, customWidths, fontScale) })]);
  }
  if (format === 'Markdown') return navigator.clipboard.writeText(markdownTable(rows, align));
  const plain = rows.map(row => row.join('\t')).join('\n');
  if (format === 'TSV') return navigator.clipboard.writeText(plain);
  // Build a clean table so data-answer and other reading metadata never enter the clipboard.
  const result = document.createElement('table');
  result.style.borderCollapse = 'collapse';
  const head = result.createTHead(), body = result.createTBody();
  rows.forEach((row, i) => {
    const tr = (i ? body : head).insertRow();
    row.forEach((value, j) => {
      const cell = document.createElement(i ? 'td' : 'th');
      cell.style.cssText = 'border:1px solid #b9bec7;padding:6px 10px';
      cell.style.textAlign = align[j] || 'left';
      cell.textContent = value;
      tr.append(cell);
    });
  });
  await navigator.clipboard.write([new ClipboardItem({
    'text/html': new Blob([result.outerHTML], { type: 'text/html' }),
    'text/plain': new Blob([plain], { type: 'text/plain' })
  })]);
}

export function initTableCopy(article, svgIcon, toast, options = {}) {
  const tableResize = initTableResize(options);
  return () => {
    closeCopyMenu();
    tableResize.resetSession();
    let tableIndex = 0;
    for (const table of article.querySelectorAll('table')) {
      const box = document.createElement('div');
      box.className = 'table-box';
      box.innerHTML = '<div class="table-actions"><span class="table-meta"></span><button type="button" class="table-reset" hidden>重置列宽</button><div class="table-copy-group"><button type="button" class="table-default">复制表格</button><button type="button" class="table-toggle" aria-label="选择复制格式" aria-expanded="false"></button><div class="table-options" hidden></div></div></div><div class="table-frame"><div class="table-scroll" tabindex="0" role="region" aria-label="数据表格"></div></div>';
      table.replaceWith(box);
      const size = box.querySelector('.table-meta');
      const resetBtn = box.querySelector('.table-reset');
      const copyGroup = box.querySelector('.table-copy-group');
      const primary = box.querySelector('.table-default');
      const toggle = box.querySelector('.table-toggle');
      const menu = box.querySelector('.table-options');
      const frame = box.querySelector('.table-frame');
      const scroll = box.querySelector('.table-scroll');
      scroll.append(table);
      size.textContent = (table.rows.length - 1) + ' 条数据 · ' + table.rows[0].cells.length + ' 列';
      primary.prepend(svgIcon('copy'));
      toggle.append(svgIcon('chevron'));
      const hide = bindCopyMenu(copyGroup, toggle, menu);
      const copy = async (format, index) => {
        if (!menu.hidden) hide(true);
        const label = index === undefined ? format : '第 ' + (index + 1) + ' ' + format;
        await copyFeedback(primary, label, () => copyTable(table, format, index), toast,
          '复制失败，请允许剪贴板写入，或手动选择表格复制');
      };
      primary.onclick = () => copy('表格');
      for (const [label, detail] of [['表格', '保留格式，适合 Word、Excel'], ['Markdown', '保留表格语法和对齐方式'], ['TSV', '用制表符分隔各列'], ['PNG', '白底整表图片，保留调整后的列宽，公式显示源码']]) {
        const button = document.createElement('button');
        const hint = document.createElement('small');
        hint.textContent = detail;
        button.append('复制 ' + label, hint);
        button.onclick = () => copy(label);
        menu.append(button);
      }
      for (const [unit, max] of [['行', table.rows.length], ['列', table.rows[0].cells.length]]) {
        const group = document.createElement('div');
        const number = document.createElement('input');
        number.type = 'number';
        number.min = number.value = 1;
        number.max = max;
        number.required = true;
        number.setAttribute('aria-label', unit + '号（含表头）');
        const button = document.createElement('button');
        button.textContent = '复制此' + unit;
        button.onclick = () => {
          if (number.reportValidity()) copy(unit, number.valueAsNumber - 1);
        };
        group.append(number, button);
        menu.append(group);
      }
      const note = document.createElement('small');
      note.textContent = '行列从 1 开始，首行为表头';
      menu.append(note);
      tableResize.enhance({ table, box, frame, scroll, resetBtn, tableIndex: tableIndex++, readCellText: cellText });
    }
  };
}
