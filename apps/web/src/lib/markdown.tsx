import type { ReactNode } from 'react';

/**
 * A small Markdown renderer that builds React elements (never HTML strings, so nothing can inject markup).
 * Blocks: paragraphs, # headings, - / * / 1. lists, - [ ] checklists, > quotes, ``` code blocks.
 * Inline: **bold**, *italic* / _italic_, ~~strike~~, `code`, [text](url) and bare http(s) links.
 * Todoist descriptions are Markdown too, so imported text looks the same.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={`md${className ? ` ${className}` : ''}`}>{blocks(text)}</div>;
}

const safeUrl = (url: string) => (/^(https?:|mailto:)/i.test(url) ? url : /^www\./i.test(url) ? `https://${url}` : null);

function blocks(src: string): ReactNode[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i]!)) code.push(lines[i++]!);
      i++;
      out.push(<pre key={key++}><code>{code.join('\n')}</code></pre>);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const level = h[1]!.length;
      const content = inline(h[2]!);
      out.push(level === 1 ? <h3 key={key++}>{content}</h3> : level === 2 ? <h4 key={key++}>{content}</h4> : <h5 key={key++}>{content}</h5>);
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) q.push(lines[i++]!.replace(/^>\s?/, ''));
      out.push(<blockquote key={key++}>{blocks(q.join('\n'))}</blockquote>);
      continue;
    }
    const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
    if (listRe.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const itemsOut: ReactNode[] = [];
      while (i < lines.length && listRe.test(lines[i]!)) {
        const m = lines[i]!.match(listRe)!;
        const body = m[3]!;
        const check = body.match(/^\[( |x|X)\]\s+(.*)$/);
        itemsOut.push(check
          ? <li key={i} className="check"><span className={`box${check[1] === ' ' ? '' : ' on'}`} aria-hidden="true" />{inline(check[2]!)}</li>
          : <li key={i}>{inline(body)}</li>);
        i++;
      }
      out.push(ordered ? <ol key={key++}>{itemsOut}</ol> : <ul key={key++}>{itemsOut}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(```|#{1,3}\s|>)/.test(lines[i]!) && !listRe.test(lines[i]!)) para.push(lines[i++]!);
    out.push(<p key={key++}>{para.flatMap((l, n) => (n ? [<br key={`b${n}`} />, ...inline(l)] : inline(l)))}</p>);
  }
  return out;
}

const INLINE = /(`[^`]+`)|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(~~([^~]+)~~)|(\*([^*\s][^*]*)\*)|(\b_([^_\s][^_]*)_\b)|((?:https?:\/\/|www\.)[^\s<>()]+[^\s<>().,;:!?'"])/;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let k = 0;
  while (rest) {
    const m = rest.match(INLINE);
    if (!m || m.index === undefined) { out.push(rest); break; }
    if (m.index) out.push(rest.slice(0, m.index));
    if (m[1]) out.push(<code key={k++}>{m[1].slice(1, -1)}</code>);
    else if (m[2]) {
      const url = safeUrl(m[4]!);
      out.push(url ? <a key={k++} href={url} target="_blank" rel="noopener noreferrer">{inline(m[3]!)}</a> : m[3]);
    } else if (m[5]) out.push(<strong key={k++}>{inline(m[6]!)}</strong>);
    else if (m[7]) out.push(<strong key={k++}>{inline(m[8]!)}</strong>);
    else if (m[9]) out.push(<s key={k++}>{inline(m[10]!)}</s>);
    else if (m[11]) out.push(<em key={k++}>{inline(m[12]!)}</em>);
    else if (m[13]) out.push(<em key={k++}>{inline(m[14]!)}</em>);
    else if (m[15]) {
      const url = safeUrl(m[15])!;
      out.push(<a key={k++} href={url} target="_blank" rel="noopener noreferrer">{m[15]}</a>);
    }
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

/** Plain text of the first line(s), for previews. */
export const plainPreview = (text: string, max = 140) =>
  text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_~`#>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
