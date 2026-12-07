// Small, safe Markdown-to-HTML converter for the lesson notes.
// Supports what the course uses: paragraphs, ## / ### headings, **bold**,
// *italic*, bullet lists, numbered lists, tables, links and "---" rules.
// All text is HTML-escaped first, so lesson content can never inject code.

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inline(s: string) {
  let t = esc(s);
  t = t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>');
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Only http(s) links and same-site paths are allowed
  t = t.replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g, '<a href="$2">$1</a>');
  return t;
}

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    if (/^-{3,}$/.test(trimmed)) { out.push('<hr>'); i++; continue; }

    const h = /^(#{2,4})\s+(.*)$/.exec(trimmed);
    if (h) {
      const level = Math.min(h[1].length, 4);
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      i++; continue;
    }

    if (trimmed.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{3,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      if (rows.length) {
        const [head, ...body] = rows;
        out.push(
          '<div class="scroll"><table><thead><tr>' +
            head.map((c) => `<th scope="col">${inline(c)}</th>`).join('') +
            '</tr></thead><tbody>' +
            body.map((r) => '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') +
            '</tbody></table></div>',
        );
      }
      continue;
    }

    if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const ordered = /^\d+\.\s+/.test(trimmed);
      const items: string[] = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        const m = ordered ? /^\d+\.\s+(.*)$/.exec(t) : /^[-*]\s+(.*)$/.exec(t);
        if (m) { items.push(m[1]); i++; continue; }
        // indented continuation or nested item: add to the last item
        if (t && /^\s{2,}/.test(lines[i]) && items.length) { items[items.length - 1] += ' ' + t.replace(/^[-*]\s+|^\d+\.\s+/, ''); i++; continue; }
        break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>` + items.map((it) => `<li>${inline(it)}</li>`).join('') + `</${tag}>`);
      continue;
    }

    // paragraph: gather until a blank line or another block starts
    const para: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (!t || /^#{2,4}\s/.test(t) || t.startsWith('|') || /^[-*]\s+/.test(t) || /^\d+\.\s+/.test(t) || /^-{3,}$/.test(t)) break;
      para.push(t); i++;
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}
