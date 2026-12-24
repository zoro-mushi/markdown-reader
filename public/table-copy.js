import { formulaMarkdown } from './formula-copy.js';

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
  for (const node of copy.querySelectorAll('button,[hidden]')) node.remove();
  for (const formula of copy.querySelectorAll('.katex,.katex-error')) formula.replaceWith(formulaMarkdown(formula));
  for (const image of copy.querySelectorAll('img')) image.replaceWith(image.alt);
  for (const br of copy.querySelectorAll('br')) br.replaceWith(' ');
  return copy.textContent.replace(/[\r\n\t]+/g, ' ').trim();
}

async function copyTable(table, format) {
  const rows = Array.from(table.rows, row => Array.from(row.cells, cellText));
  const align = Array.from(table.rows[0].cells, cell => cell.style.textAlign);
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

export function initTableCopy(article, svgIcon, toast) {
  let close;
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('.table-actions')) close?.();
  });
  window.addEventListener('keydown', e => {
    if (close && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  }, true);
  return () => {
    close?.();
    for (const table of article.querySelectorAll('table')) {
      const box = document.createElement('div');
      box.className = 'table-box';
      box.innerHTML = '<div class="table-actions"><span></span><button class="table-default">复制表格</button><button class="table-toggle" aria-label="选择复制格式" aria-expanded="false"></button><div class="table-options" hidden></div></div><div class="table-scroll" tabindex="0" role="region" aria-label="数据表格"></div>';
      table.replaceWith(box);
      box.lastChild.append(table);
      const bar = box.firstChild;
      const [size, primary, toggle, menu] = bar.children;
      size.textContent = (table.rows.length - 1) + ' 条数据 · ' + table.rows[0].cells.length + ' 列';
      primary.prepend(svgIcon('copy'));
      toggle.append(svgIcon('chevron'));
      const hide = restore => {
        menu.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        close = null;
        if (restore) toggle.focus({ preventScroll: true });
      };
      toggle.onclick = () => {
        if (!menu.hidden) return hide();
        close?.();
        close = hide;
        menu.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        menu.classList.toggle('above', innerHeight - toggle.getBoundingClientRect().bottom < menu.offsetHeight + 12);
      };
      bar.onfocusout = e => { if (!menu.hidden && !bar.contains(e.relatedTarget)) hide(); };
      const copy = async format => {
        if (!menu.hidden) hide(true);
        try {
          await copyTable(table, format);
          toast('已复制' + format);
        } catch { toast('复制失败，请允许剪贴板写入，或手动选择表格复制'); }
      };
      primary.onclick = () => copy('表格');
      for (const [label, detail] of [['表格', '保留格式，适合 Word、Excel'], ['Markdown', '保留表格语法和对齐方式'], ['TSV', '用制表符分隔各列']]) {
        const button = document.createElement('button');
        const hint = document.createElement('small');
        hint.textContent = detail;
        button.append('复制 ' + label, hint);
        button.onclick = () => copy(label);
        menu.append(button);
      }
    }
  };
}
