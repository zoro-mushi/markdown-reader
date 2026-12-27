import MarkdownIt from 'markdown-it';
import { collectGroups } from './record-groups.js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';

const digest = data => createHash('sha256').update(data).digest('hex');
// Empty form prompts and bare labels are not evidence of authorship.
const promptLine = /^(?:请(?:填写|输入|列出|在|将)|填写说明|说明[：:]|如有.+请|(?:此|本).{0,12}仅供|\[\s*\])|(?:如下[：:。]?|[：:]|_{3,})$/;
// Shared directions and sample rows cannot establish authorship across files.
const instruction = /^(?:(?:\d+[.、]\s*)?(?:填报要求|填表说明|填报说明|填写要求|统计口径|本表用于|填报完成后|填写完成后|填表后|示例[：:]))|请(?:在|于|及时)[^。]{0,80}(?:填报|填写|归档|提交)/;
const labelColumn = /^(?:序号|行号|No\.?|#|指标(?:名称|项)?|项目名称|指标类别|字段(?:名)?|考核指标|考核项目|单位)$/i;
const sampleRow = /^(?:示例|样例|范例|例如)(?:$|[：: ]|项目|任务|数据)/;
const canonical = file => process.platform === 'win32' ? file.toLowerCase() : file;

const placeholder = /^(?:[-—–_…./·\s]+|待填(?:写)?[.…。]*|待补充|请填写.*|请输入.*|占位符|暂无|空白|N\/A|TBD|TODO|\[ *\]|\{\{[^}]*\}\}|<[^>]+>)?$/i;
// Use the same Markdown grammar for identity checks and the review excerpt.
// Escaped punctuation, code and link targets are data, not presentation.
const parser = new MarkdownIt().disable('text_join');
export const evidenceVersion = 4;
function inlineText(token, labelsOnly = false) {
  return token.children.map(part => {
    switch (part.type) {
      case 'softbreak': case 'hardbreak': return '\n';
      case 'code_inline': return part.markup + part.content + part.markup;
      case 'text_special': return part.markup || part.content;
      case 'link_open': return labelsOnly ? '' : '[' + part.attrGet('href') + ']';
      case 'image': return '![' + part.content + '](' + part.attrGet('src') + ')';
      case 's_open': case 's_close': return part.markup;
      default: return part.content;
    }
  }).join('').trim();
}

export function analyzeMarkdown(text) {
  const front = text.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0] || '';
  const lines = [], context = [], headings = [front], sample = [], prose = [];
  let hasContent = false;
  let rows = null, header, cells, firstTable = true, heading = false;
  function add(line, filled = false) {
    if (!line) return;
    lines.push(line);
    if (!filled) context.push(line);
  }
  for (const token of parser.parse(text.slice(front.length), {})) {
    switch (token.type) {
      case 'heading_open': heading = true; break;
      case 'heading_close': heading = false; break;
      case 'code_block': case 'fence':
        hasContent = true;
        add(JSON.stringify([token.type, token.info, token.content]));
        prose.push(token.content.trim());
        break;
      case 'table_open':
        rows ??= [];
        header = null;
        break;
      case 'table_close': firstTable = false; break;
      case 'tr_open': cells = []; break;
      case 'tr_close': {
        const filled = !!header && !cells.some(cell => sampleRow.test(cell)) &&
          cells.some((cell, j) => !labelColumn.test(header[j]) &&
            !placeholder.test(cell) && !promptLine.test(cell));
        if (firstTable && sample.length < 4) sample.push(cells.slice(0, 4).map(cell => cell.slice(0, 40)));
        if (filled) rows.push(cells);
        const values = header && !filled ? cells.map(v => /^[-—–…]+$/.test(v) ? '' : v) : cells;
        add(JSON.stringify(values), filled);
        header ??= cells.map(label => label.replace(/\s*[（(]必填[）)]$/, ''));
        cells = null;
        break;
      }
      case 'inline': {
        const value = inlineText(token);
        if (cells) cells.push(value);
        else if (heading) headings.push(value);
        else {
          // Keep destinations in the digest, but classify visible directions
          // independently of links and soft wrapping after punctuation.
          const visible = inlineText(token, true).replace(/([，,、；;])\s*\n/g, '$1');
          hasContent ||= visible.split('\n').map(line => line.trim()).some(line =>
            !promptLine.test(line) && !instruction.test(line) && !placeholder.test(line));
          for (const line of value.split('\n')) {
            const trimmed = line.trim();
            if (trimmed) prose.push(trimmed);
            add(trimmed);
          }
        }
        break;
      }
    }
  }
  return { lines, prose, hasContent, headings: digest(JSON.stringify(headings)), title: headings[1]?.slice(0, 100), sample,
    table: rows && { rows, context: digest(context.join('\n')) } };
}

// Pin the read to one file and verify that its path still represents that
// revision. A replacement during I/O must not supply text for an older ID.
export async function readRevision(file, expected) {
  const same = stat => ['dev', 'ino', 'birthtimeMs', 'mtimeMs', 'ctimeMs', 'size']
    .every(key => stat[key] === expected[key]);
  const handle = await fs.open(file, 'r');
  try {
    if (same(await handle.stat())) {
      const bytes = await handle.readFile();
      if (same(await fs.stat(file))) return bytes;
    }
    throw new Error('读取期间文件已变化，请重新扫描文档库');
  } finally { await handle.close(); }
}

// Cache only digests, never the contents of removed documents.
export async function evidence(file, stat, revision, previous, physical = previous?.identity) {
  if (previous?.identity === physical && previous?.revision === revision && previous.body?.hash &&
      previous.body.evidenceVersion === evidenceVersion && previous.body.table !== undefined && previous.digest) {
    return { digest: previous.digest, body: previous.body };
  }
  if (stat.size > 10 * 1024 * 1024) return {};
  const bytes = await readRevision(file, stat);
  const text = bytes.toString('utf8');
  const { lines, headings, table, hasContent } = analyzeMarkdown(text);
  const rows = table?.rows.map(row => JSON.stringify(row));
  // Preserve every changed line in the evidence. Uniform sampling can miss a
  // single short answer between two long boilerplate sections.
  const prose = lines.join('\n');
  const body = { evidenceVersion, headings, length: prose.length, hash: digest(prose), count: lines.length,
    table: table && { count: rows.length, hash: digest(rows.join('\n')), context: table.context },
    emptyForm: !hasContent && !rows?.length };
  if (lines.length <= 64) body.lines = lines.map(lineHash);
  else body.tail = lines.slice(-32).map(lineHash);
  // Check long append/prepend saves without persisting an unbounded line index.
  const prior = previous?.body;
  if (prior?.table?.count && rows?.length > prior.table.count &&
      digest(rows.slice(0, prior.table.count).join('\n')) === prior.table.hash) {
    body.table.extends = prior.table.hash;
  }
  // Require a whole-line boundary: changing 12 to 120 is not an append.
  if (prior?.count >= 2 && prior.count < body.count && prior.length < body.length && prior.length >= .7 * body.length &&
      ((prose[prior.length] === '\n' && digest(prose.slice(0, prior.length)) === prior.hash) ||
       (prose.at(-prior.length - 1) === '\n' && digest(prose.slice(-prior.length)) === prior.hash))) {
    body.extends = prior.hash;
  }
  return { digest: digest(bytes), body };
}

export const lineHash = line => digest(line).slice(0, 24);
function continuous(a, b) {
  const old = a.body, current = b.body;
  if (old?.evidenceVersion !== evidenceVersion || !old.length || !current?.length || !old.hash || old.emptyForm || current.emptyForm) return false;
  if (old.table || current.table) {
    if (!old.table?.count || !current.table?.count) {
      return old.hash === current.hash && old.headings === current.headings;
    }
    if (current.table.extends === old.table.hash && old.table.context === current.table.context) return true;
    if (old.table.hash !== current.table.hash) return false;
  }
  if (old.hash === current.hash) return old.headings === current.headings;
  if (current.extends === old.hash) return true;
  // A different physical file needs positive evidence. Accept an insertion
  // only when all previous paragraphs survive in order, not a shared footer.
  if (!old.lines || !current.lines || new Set(old.lines).size < 2 ||
      old.length < .7 * current.length || current.lines.length <= old.lines.length) return false;
  let cursor = 0;
  for (const hash of current.lines) if (hash === old.lines[cursor]) cursor++;
  return cursor === old.lines.length;
}

function index(items, key) {
  const groups = new Map();
  for (const item of items) {
    const value = key(item);
    if (!value) continue;
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(item);
  }
  return groups;
}

export function assignDocuments(documents, scanned) {
  const old = Object.entries(documents).filter(([, d]) => !d.detached && !d.heldFor && !d.parked).map(([id, d]) => ({ ...d, id }));
  const available = new Set(old);
  const matches = new Map();
  // Reserve every physical match before allowing atomic saves to claim a path.
  function pair(key, accept = () => true) {
    const prior = index(available, key);
    const current = index(scanned.filter(f => !matches.has(f)), key);
    for (const [k, files] of current) {
      if (files.length !== 1) continue;
      const candidates = prior.get(k)?.filter(previous => accept(previous, files[0]));
      if (candidates?.length !== 1) continue;
      matches.set(files[0], candidates[0].id);
      available.delete(candidates[0]);
    }
  }
  pair(d => JSON.stringify([canonical(d.path), d.identity]));
  pair(d => d.identity);
  pair(d => canonical(d.path), continuous);

  const next = new Map();
  let changed = false;
  for (const item of scanned) {
    const { identity, digest, body, ...file } = item;
    const id = matches.get(item) || randomUUID();
    const previous = documents[id];
    if (previous?.path !== file.path || previous.identity !== identity || previous.revision !== file.revision ||
        previous.digest !== digest || (body && (previous.body?.evidenceVersion !== evidenceVersion || previous.body?.table === undefined))) {
      documents[id] = { ...previous, path: file.path, identity, digest, body, revision: file.revision };
      changed = true;
    }
    next.set(id, { ...file, id });
  }
  const paths = index(next.values(), d => canonical(d.path));
  const hashes = index(next.values(), d => documents[d.id].digest);
  const retained = [];
  const occupied = new Set();
  const physical = index(next.values(), f => documents[f.id].identity);
  for (const [id, doc] of Object.entries(documents)) {
    if (!doc.heldFor && !doc.detached) continue;
    // Legacy detached records lack an original path. Only offer an unambiguous
    // current file; never infer that the original has returned in this case.
    const same = physical.get(doc.identity) || [];
    const active = doc.heldFor || (same.length === 1 ? same[0].id : null);
    const current = next.get(active);
    const returned = doc.heldFor && same.length === 1 && same[0].id !== active && !doc.legacy
      ? same[0] : null;
    occupied.add(active);
    if (returned) occupied.add(returned.id);
    retained.push({ id, path: doc.path, originalId: doc.originalId || active,
      active, currentPath: current?.path, revision: current?.revision, returned });
  }
  const grouped = collectGroups(documents, next, retained);
  for (const group of grouped.groups) for (const id of group.ids) occupied.add(id);
  const pending = [];
  for (const d of available) {
    if (occupied.has(d.id)) continue;
    const samePath = paths.get(canonical(d.path)) || [];
    const sameContent = hashes.get(d.digest) || [];
    // A missing file and thousands of identical templates must not produce a quadratic snapshot.
    const candidates = [...new Set([...samePath, ...sameContent.slice(0, 20)])].filter(f => !occupied.has(f.id));
    if (candidates.length) pending.push({ id: d.id, path: d.path, more: sameContent.length > 20, candidates: candidates.map(f => ({
      id: f.id, path: f.path, revision: f.revision, sameContent: sameContent.includes(f)
    })) });
  }
  return { next, pending, retained: retained.filter(r => r.currentPath && !documents[r.id].group),
    groups: grouped.groups, changed: changed || grouped.changed };
}
