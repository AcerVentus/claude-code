// Markdown in and out. Out: a document (as JSON) becomes Markdown text. In: Markdown text
// becomes plain HTML, which the editor then reads the way it reads a pasted web page.
import { headingLevel } from './model.js';
import { computeMarkers } from './numbering.js';

const escText = (s) => s.replace(/([\\`*_[\]])/g, '\\$1').replace(/^(#{1,6}\s|>\s|[-+]\s|\d+[.)]\s)/, '\\$1');

function inlineMd(nodes, notes) {
  let out = '';
  for (const n of nodes || []) {
    const marks = n.marks || [];
    const has = (t) => marks.find((m) => m.type === t);
    if (has('del')) continue; // text that is marked as deleted is left out
    let s = '';
    if (n.type === 'text') s = escText(n.text);
    else if (n.type === 'hard_break') { out += '  \n'; continue; } else if (n.type === 'tab') { out += '\t'; continue; } else if (n.type === 'image') s = `![${(n.attrs.alt || '').replace(/[[\]]/g, '')}](${n.attrs.src})`;
    else if (n.type === 'field') s = escText(n.attrs.text || '');
    else if (n.type === 'note') { notes.push(n); s = `[^${notes.length}]`; } else continue;
    if (!s) continue;
    // marks go around the text, with any spaces at the edges kept outside them
    const wrapWith = (str, a, b = a) => { const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(str); return m[2] ? `${m[1]}${a}${m[2]}${b}${m[3]}` : str; };
    const cs = has('charStyle');
    if (cs && cs.attrs.id === 'CodeChar' && n.type === 'text') s = `\`${n.text.replace(/`/g, "'")}\``;
    const bold = has('bold'), italic = has('italic');
    if (bold && bold.attrs.on !== false) s = wrapWith(s, '**');
    if (italic && italic.attrs.on !== false) s = wrapWith(s, '*');
    if (has('strike')) s = wrapWith(s, '~~');
    const link = has('link');
    if (link) s = `[${s}](${String(link.attrs.href).replace(/[()\s]/g, encodeURIComponent)})`;
    out += s;
  }
  return out;
}
const cellText = (cell, notes) => (cell.content || []).map((b) => (b.type === 'paragraph' ? inlineMd(b.content, notes) : '')).filter(Boolean).join(' ').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function docToMarkdown(doc) {
  const styles = doc.attrs.styles || {};
  const markers = computeMarkers(doc);
  const notes = [];
  const lines = [];
  const shift = JSON.stringify(doc.content || []).includes('"style":"Title"') ? 1 : 0;
  let prev = null; // 'list' | 'code' | 'quote' | 'para' | null
  const gap = (kind) => { if (lines.length && !(prev === kind && (kind === 'list' || kind === 'code' || kind === 'quote'))) lines.push(''); prev = kind; };
  const endCode = () => { if (prev === 'code') lines.push('```'); };
  const block = (b) => {
    if (b.type === 'paragraph') {
      if (b.attrs.track && b.attrs.track.type === 'del' && !(b.content || []).some((n) => !(n.marks || []).some((m) => m.type === 'del'))) return;
      const style = b.attrs.style;
      const text = inlineMd(b.content, notes);
      if (style === 'Code') {
        if (prev !== 'code') { gap('code'); lines.push('```'); }
        lines.push((b.content || []).map((n) => (n.type === 'text' ? n.text : n.type === 'tab' ? '\t' : n.type === 'hard_break' ? '\n' : '')).join(''));
        return;
      }
      endCode();
      const m = markers.get(b);
      if (m) {
        const kind = (doc.attrs.numbering[m.numId] || {}).kind || 'bullet';
        const pad = '    '.repeat(m.level);
        const lead = kind === 'check' ? `- [${b.attrs.pPr && b.attrs.pPr.checked ? 'x' : ' '}] ` : kind === 'number' ? `${m.count || 1}. ` : '- ';
        gap('list');
        lines.push(pad + lead + text);
        return;
      }
      // a document with a title keeps "#" for it, and its headings start at "##"
      const own = headingLevel(styles, style);
      const lvl = style === 'Title' ? 1 : own ? Math.min(6, own + shift) : 0;
      if (style === 'Subtitle' && text.trim()) { gap('para'); lines.push(`*${text.replace(/^\*|\*$/g, '')}*`); return; }
      if (lvl >= 1 && lvl <= 6 && text.trim()) { gap('head'); lines.push(`${'#'.repeat(lvl)} ${text.replace(/^\\(#)/, '$1')}`); return; }
      if (style === 'Quote' || style === 'IntenseQuote') { gap('quote'); lines.push(`> ${text}`); return; }
      if (!text.trim()) { prev = prev === 'list' ? 'para' : prev; return; }
      gap('para');
      lines.push(text);
      return;
    }
    endCode();
    if (b.type === 'table') {
      const rows = (b.content || []).map((r) => (r.content || []).map((c) => cellText(c, notes)));
      if (!rows.length) return;
      const width = Math.max(...rows.map((r) => r.length));
      const fmt = (r) => `| ${Array.from({ length: width }, (_, i) => r[i] || ' ').join(' | ')} |`;
      gap('table');
      lines.push(fmt(rows[0]), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(fmt));
      return;
    }
    if (b.type === 'toc') {
      gap('toc');
      if (b.attrs.title) lines.push(`**${escText(b.attrs.title)}**`, '');
      for (const e of b.attrs.entries || []) lines.push(`${'    '.repeat(Math.max(0, e.level - (b.attrs.min || 1)))}- ${escText(e.text)}`);
      prev = 'list';
    }
  };
  for (const sec of doc.content || []) for (const b of sec.content || []) block(b);
  endCode();
  if (notes.length) {
    lines.push('');
    notes.forEach((n, i) => {
      const body = (n.attrs.content || []).map((b) => (b.type === 'paragraph' ? inlineMd(b.content, []) : '')).filter(Boolean).join(' ');
      lines.push(`[^${i + 1}]: ${body}`);
    });
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

// ---- Markdown to HTML -------------------------------------------------------------------
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function inlineHtml(src) {
  const keep = [];
  const stash = (html) => { keep.push(html); return `\u0000${keep.length - 1}\u0000`; };
  let s = src.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, (m, c) => stash(escHtml(c)));
  s = s.replace(/`([^`]+)`/g, (m, c) => stash(`<code>${escHtml(c)}</code>`));
  s = escHtml(s);
  s = s.replace(/!\[([^\]]*)\]\((data:image\/[^)\s]+)\)/g, (m, alt, url) => stash(`<img alt="${alt}" src="${url}">`));
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, text, url) => (/^(https?:|mailto:|tel:|#)/i.test(url) ? `<a href="${url}">${text}</a>` : text));
  s = s.replace(/&lt;((?:https?:\/\/|mailto:)[^\s&]+)&gt;/g, '<a href="$1">$1</a>');
  s = s.replace(/(\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\1/g, '<strong>$2</strong>');
  s = s.replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w_])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/~~(?=\S)([\s\S]+?)(?<=\S)~~/g, '<s>$1</s>');
  s = s.replace(/ {2,}\n/g, '<br>').replace(/\n/g, ' ');
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => keep[Number(i)]);
}

export function markdownToHtml(md) {
  const lines = String(md).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const out = [];
  let i = 0;
  const isList = (l) => /^(\s*)([-*+]|\d+[.)])\s+/.exec(l);
  const isRule = (l) => /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l);
  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      for (const l of body.length ? body : ['']) out.push(`<pre>${escHtml(l)}</pre>`);
      continue;
    }
    const head = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (head) { out.push(`<h${head[1].length}>${inlineHtml(head[2])}</h${head[1].length}>`); i++; continue; }
    if (isRule(line)) { out.push('<p></p>'); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      const paras = body.join('\n').split(/\n\s*\n/);
      out.push(`<blockquote>${paras.map((p) => `<p>${inlineHtml(p)}</p>`).join('')}</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const rows = [cells(line)];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      const width = Math.max(...rows.map((r) => r.length));
      out.push(`<table>${rows.map((r) => `<tr>${Array.from({ length: width }, (_, k) => `<td><p>${inlineHtml(r[k] || '')}</p></td>`).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (isList(line)) {
      // every item becomes a flat entry with a depth; nested lists are rebuilt from the depths
      const items = [];
      const indents = [];
      while (i < lines.length) {
        const m = isList(lines[i]);
        if (m) {
          const indent = m[1].length;
          while (indents.length && indent < indents[indents.length - 1]) indents.pop();
          if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
          let text = lines[i].slice(m[0].length);
          const task = /^\[( |x|X)\]\s+/.exec(text);
          if (task) text = text.slice(task[0].length);
          items.push({ depth: indents.length - 1, ordered: /\d/.test(m[2]), task: task ? (task[1] === ' ' ? 'open' : 'done') : null, text });
          i++;
        } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) { items[items.length - 1].text += `\n${lines[i].trim()}`; i++; } else if (!lines[i].trim() && i + 1 < lines.length && isList(lines[i + 1])) i++;
        else break;
      }
      const build = (from, depth) => {
        let html = '';
        let k = from;
        const ordered = items[from].ordered;
        html += ordered ? '<ol>' : '<ul>';
        while (k < items.length && items[k].depth >= depth) {
          if (items[k].depth > depth) { const [inner, next] = build(k, items[k].depth); html = html.replace(/<\/li>$/, `${inner}</li>`); k = next; continue; }
          const it = items[k];
          // a change from bullets to numbers (or to check boxes) at the same depth starts a new list
          if (it.ordered !== ordered || !!it.task !== !!items[from].task) break;
          html += `<li>${it.task ? `<input type="checkbox"${it.task === 'done' ? ' checked' : ''}>` : ''}${inlineHtml(it.text)}</li>`;
          k++;
        }
        html += ordered ? '</ol>' : '</ul>';
        return [html, k];
      };
      let k = 0;
      while (k < items.length) { const [html, next] = build(k, items[k].depth); out.push(html); k = next; }
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s{0,3}#{1,6}\s/.test(lines[i]) && !/^\s*(```|~~~)/.test(lines[i]) && !/^\s*>/.test(lines[i]) && !isList(lines[i]) && !(para.length && isRule(lines[i]))) para.push(lines[i++]);
    out.push(`<p>${inlineHtml(para.join('\n'))}</p>`);
  }
  return out.join('\n');
}
