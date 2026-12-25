import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import texmath from 'markdown-it-texmath';
import katex from 'katex';
import hljs from 'highlight.js';

// Prevent unclosed currency signs (e.g. "$100") from spanning across another "$" or backticked code.
const dollarInlineRule = texmath.rules.dollars.inline.find(rule => rule.name === 'math_inline');
if (dollarInlineRule) dollarInlineRule.rex = /\$((?:[^\s\\`$])|(?:\S[^`$]*?[^\s\\`$]))\$/gy;

const md = new MarkdownIt({
  html: false,
  linkify: false,
  typographer: false,
  highlight(str, lang) {
    const language = (lang || '').trim().split(/\s+/)[0].toLowerCase();
    if (!language || language === 'mermaid') return '';
    if (hljs.getLanguage(language)) {
      try {
        return `<pre><code class="hljs language-${md.utils.escapeHtml(language)}">${hljs.highlight(str, { language, ignoreIllegals: true }).value}</code></pre>`;
      } catch {
        // Fall back to plain escaped code below.
      }
    }
    return '';
  }
})
  .use(taskLists)
  .use(texmath, {
    engine: katex,
    delimiters: ['dollars', 'brackets'],
    katexOptions: { throwOnError: false, strict: 'ignore', trust: false }
  });
function tokenLineRange(token, frontLines = 0) {
  if (!Array.isArray(token?.map) || token.map.length < 2) return null;
  const start = frontLines + token.map[0] + 1;
  const end = Math.max(start, frontLines + token.map[1]);
  return { start, end };
}

const escape = md.utils.escapeHtml;
const fence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const range = tokenLineRange(token, env.frontLines || 0);
  const lineAttr = range ? ` data-line="${range.start}"` : '';
  const endAttr = range ? ` data-line-end="${range.end}"` : '';
  if (token.info.trim().toLowerCase() === 'mermaid') {
    return `<figure class="diagram" data-diagram-state="pending"${lineAttr}><div class="diagram-bar"><span class="diagram-label">Mermaid</span><div class="diagram-actions"><button type="button" class="diagram-action" data-diagram-action="zoom-out" aria-label="缩小 Mermaid 图" title="缩小" disabled>−</button><span class="diagram-scale" aria-live="polite">100%</span><button type="button" class="diagram-action" data-diagram-action="zoom-in" aria-label="放大 Mermaid 图" title="放大" disabled>＋</button><button type="button" class="diagram-action diagram-fit" data-diagram-action="fit" aria-label="让 Mermaid 图适应宽度" title="适应宽度" disabled>适应</button><button type="button" class="diagram-action diagram-expand" data-diagram-action="expand" aria-label="展开 Mermaid 图" title="展开" disabled>展开</button><span class="diagram-divider" aria-hidden="true"></span><div class="diagram-copy-group">
      <button type="button" data-diagram-action="copy-png" title="复制完整 PNG 图片" disabled>复制图片</button>
      <button type="button" class="diagram-toggle" aria-label="更多图形操作" aria-expanded="false"></button>
      <div class="diagram-options" hidden>
        <button type="button" class="diagram-copy">复制 Mermaid 源码</button>
        <button type="button" data-diagram-action="export-svg" disabled>下载 SVG</button>
        <button type="button" data-diagram-action="export-png" disabled>下载 PNG</button>
      </div>
    </div></div></div><div class="diagram-viewport" tabindex="0" role="region" aria-label="Mermaid 图，可使用加号、减号或 Ctrl/Command 加滚轮缩放"><div class="diagram-canvas" data-mermaid="${escape(token.content)}"></div></div><div class="diagram-status" role="status">正在渲染图形…</div><details><summary>查看图形源码</summary><pre><code>${escape(token.content)}</code></pre></details></figure>`;
  }
  env.codeBlockIndex = (env.codeBlockIndex || 0) + 1;
  return `<div class="code-block" data-block="c-${env.codeBlockIndex - 1}"${lineAttr}${endAttr} data-code-offset="1"><div class="code-bar"><span>${escape(token.info.trim() || '文本')}</span><button type="button" class="copy-code">复制</button></div>${fence(tokens, index, options, env, renderer)}</div>`;
};

const codeBlock = md.renderer.rules.code_block;
md.renderer.rules.code_block = (tokens, index, options, env, renderer) => {
  const rendered = codeBlock
    ? codeBlock(tokens, index, options, env, renderer)
    : `<pre${renderer.renderAttrs(tokens[index])}><code>${escape(tokens[index].content)}</code></pre>\n`;
  const range = tokenLineRange(tokens[index], env.frontLines || 0);
  if (!range) return rendered;
  return rendered.replace(/^<pre/, `<pre data-line="${range.start}" data-line-end="${range.end}" data-code-offset="0"`);
};

// Display formulas become annotatable blocks; inline formulas stay inside their paragraph.
for (const name of ['math_block', 'math_block_eqno']) {
  const original = md.renderer.rules[name];
  if (!original) continue;
  md.renderer.rules[name] = (tokens, index, options, env, renderer) => {
    env.mathBlockIndex = (env.mathBlockIndex || 0) + 1;
    const range = tokenLineRange(tokens[index], env.frontLines || 0);
    const lineAttrs = range ? ` data-line="${range.start}" data-line-end="${range.end}"` : '';
    return original(tokens, index, options, env, renderer).replace(/^<section/, `<section data-block="m-${env.mathBlockIndex - 1}"${lineAttrs}`);
  };
}

export function renderMarkdown(source, fallbackTitle, resolveResource = value => value) {
  let title;
  source = source.replace(/^\uFEFF/, '');
  const front = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const frontLines = front ? (front[0].match(/\n/g) || []).length : 0;
  if (front) {
    title = front[1].match(/^title:\s*(.+)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '');
    source = source.slice(front[0].length);
  }
  const renderEnv = { codeBlockIndex: 0, mathBlockIndex: 0, frontLines };
  const tokens = md.parse(source, renderEnv);
  const headings = [];
  const stats = { words: 0, codeBlocks: 0, codeLines: 0, images: 0 };
  const wordPattern = /\p{Script=Han}|[a-zA-Z]+(?:['’][a-zA-Z]+)*|\p{N}+|[\p{L}&&\P{Script=Han}]+/gv;
  const used = new Set();
  let paragraph = 0;
  let headingIndex = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const range = tokenLineRange(token, frontLines);
    if (token.type === 'code_block' || (token.type === 'fence' && token.info.trim().toLowerCase() !== 'mermaid')) {
      stats.codeBlocks++;
      stats.codeLines += token.content ? token.content.trimEnd().split('\n').length : 0;
    }
    if (token.type === 'heading_open') {
      const children = tokens[i + 1]?.children || [];
      const text = children.filter(c => ['text', 'code_inline', 'image', 'math_inline'].includes(c.type)).map(c => c.content).join('');
      const base = `md-${text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-') || 'section'}`;
      let anchor = base;
      let suffix = 1;
      while (used.has(anchor)) anchor = `${base}-${suffix++}`;
      used.add(anchor);
      token.attrSet('id', anchor);
      // Separate prefix keeps numeric paragraph indexes stable for previously saved records.
      token.attrSet('data-block', `h-${headingIndex++}`);
      if (range) token.attrSet('data-line', String(range.start));
      headings.push({ id: anchor, text, level: Number(token.tag[1]), ...(range ? { line: range.start } : {}) });
    }
    if (token.type === 'paragraph_open' || token.type === 'list_item_open' || token.type === 'table_open') {
      token.attrSet('data-block', String(paragraph++));
      if (range) {
        token.attrSet('data-line', String(range.start));
        token.attrSet('data-line-end', String(range.end));
      }
    }
    if ((token.type === 'blockquote_open' || token.type === 'hr') && range) {
      token.attrSet('data-line', String(range.start));
      token.attrSet('data-line-end', String(range.end));
    }
    if (token.type === 'tr_open' && range) {
      token.attrSet('data-line', String(range.start));
    }
    for (const child of token.children || []) {
      if (child.type === 'image') stats.images++;
      if (child.type === 'text' || child.type === 'code_inline') {
        while (wordPattern.exec(child.content)) stats.words++;
      }
      if (child.type === 'link_open') {
        const href = child.attrGet('href') || '';
        child.attrSet('href', resolveResource(href, 'link'));
        // 禁止拖拽链接，便于直接选中链接文字进行标注
        child.attrSet('draggable', 'false');
        if (/^https?:/i.test(href)) {
          child.attrSet('target', '_blank');
          child.attrSet('rel', 'noopener noreferrer');
        }
      }
      if (child.type === 'image') {
        child.attrSet('src', resolveResource(child.attrGet('src') || '', 'image'));
        child.attrSet('loading', 'lazy');
        child.attrSet('referrerpolicy', 'no-referrer');
      }
    }
  }
  return { title: title || headings[0]?.text || fallbackTitle, headings, stats, html: md.renderer.render(tokens, md.options, renderEnv) };
}
