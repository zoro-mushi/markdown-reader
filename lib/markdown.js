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
const escape = md.utils.escapeHtml;
const fence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  if (token.info.trim().toLowerCase() === 'mermaid') {
    return `<figure class="diagram" data-diagram-state="pending"><div class="diagram-bar"><span class="diagram-label">Mermaid</span><div class="diagram-actions"><button type="button" class="diagram-action" data-diagram-action="zoom-out" aria-label="缩小 Mermaid 图" title="缩小" disabled>−</button><span class="diagram-scale" aria-live="polite">100%</span><button type="button" class="diagram-action" data-diagram-action="zoom-in" aria-label="放大 Mermaid 图" title="放大" disabled>＋</button><button type="button" class="diagram-action diagram-fit" data-diagram-action="fit" aria-label="让 Mermaid 图适应宽度" title="适应宽度" disabled>适应</button><button type="button" class="diagram-action diagram-expand" data-diagram-action="expand" aria-label="展开 Mermaid 图" title="展开" disabled>展开</button><span class="diagram-divider" aria-hidden="true"></span><button type="button" class="diagram-action diagram-copy" aria-label="复制 Mermaid 源码" title="复制源码">复制</button><button type="button" class="diagram-action" data-diagram-action="export-svg" aria-label="导出 SVG 图片" title="导出 SVG" disabled>SVG</button><button type="button" class="diagram-action" data-diagram-action="export-png" aria-label="导出 PNG 图片" title="导出 PNG" disabled>PNG</button></div></div><div class="diagram-viewport" tabindex="0" role="region" aria-label="Mermaid 图，可使用加号、减号或 Ctrl/Command 加滚轮缩放"><div class="diagram-canvas" data-mermaid="${escape(token.content)}"></div></div><div class="diagram-status" role="status">正在渲染图形…</div><details><summary>查看图形源码</summary><pre><code>${escape(token.content)}</code></pre></details></figure>`;
  }
  return `<div class="code-block"><div class="code-bar"><span>${escape(token.info.trim() || '文本')}</span><button type="button" class="copy-code">复制</button></div>${fence(tokens, index, options, env, renderer)}</div>`;
};

export function renderMarkdown(source, fallbackTitle, resolveResource = value => value) {
  let title;
  source = source.replace(/^\uFEFF/, '');
  const front = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (front) {
    title = front[1].match(/^title:\s*(.+)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '');
    source = source.slice(front[0].length);
  }
  const tokens = md.parse(source, {});
  const headings = [];
  const used = new Set();
  let paragraph = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'heading_open') {
      const children = tokens[i + 1]?.children || [];
      const text = children.filter(c => ['text', 'code_inline', 'image', 'math_inline'].includes(c.type)).map(c => c.content).join('');
      const base = `md-${text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-') || 'section'}`;
      let anchor = base;
      let suffix = 1;
      while (used.has(anchor)) anchor = `${base}-${suffix++}`;
      used.add(anchor);
      token.attrSet('id', anchor);
      headings.push({ id: anchor, text, level: Number(token.tag[1]) });
    }
    if (token.type === 'paragraph_open' || token.type === 'list_item_open' || token.type === 'table_open') {
      token.attrSet('data-block', String(paragraph++));
    }
    for (const child of token.children || []) {
      if (child.type === 'link_open') {
        const href = child.attrGet('href') || '';
        child.attrSet('href', resolveResource(href, 'link'));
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
  return { title: title || headings[0]?.text || fallbackTitle, headings, html: md.renderer.render(tokens, md.options, {}) };
}
