/** Release notes: a small Markdown subset rendered as React elements (no HTML is ever injected). */

import type { ReactNode } from "react";

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; url: string | null };

export type ListItem = { inline: Inline[]; children: Inline[][] };

export type Block =
  | { type: "heading"; level: 1 | 2 | 3; inline: Inline[] }
  | { type: "list"; items: ListItem[] }
  | { type: "paragraph"; inline: Inline[] };

const INLINE_PATTERN = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_PATTERN)) {
    const index = m.index ?? 0;
    if (index > last) out.push({ kind: "text", text: text.slice(last, index) });
    if (m[1] !== undefined) out.push({ kind: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "bold", text: m[2] });
    else out.push({ kind: "link", text: m[3], url: m[4].startsWith("https://") ? m[4] : null });
    last = index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

const HEADING = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const BULLET = /^(\s*)[-*]\s+(.*)$/;

/** Parses headings (levels 1 to 3), bullet lists with one nesting level, and paragraphs. */
export function parseNotes(body: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: ListItem[] | null = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: "paragraph", inline: parseInline(paragraph.join(" ")) });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      blocks.push({ type: "list", items: list });
      list = null;
    }
  };

  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (line.trim() === "") {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3,
        inline: parseInline(heading[2]),
      });
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flushParagraph();
      const nested = bullet[1].length >= 2 && list !== null && list.length > 0;
      if (nested) list![list!.length - 1].children.push(parseInline(bullet[2]));
      else (list ??= []).push({ inline: parseInline(bullet[2]), children: [] });
      continue;
    }
    if (list && /^\s+\S/.test(raw) && list.length > 0) {
      // Continuation of the previous list item.
      const item = list[list.length - 1];
      item.inline = [...item.inline, ...parseInline(" " + line.trim())];
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushList();
  return blocks;
}

/** The no-change sentence, also when written as a single list item. */
const NO_CHANGE = /^(?:[-*]\s+)?no change to recorded data\.?$/i;

/** Content of the `### Recorded data` section; null when absent, empty, or "No change to recorded data." */
export function recordedDataChange(body: string): string | null {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^###\s+Recorded data\s*$/i.test(l.trim()));
  if (start === -1) return null;
  const content: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{2,3}\s/.test(line.trim())) break;
    content.push(line);
  }
  const text = content.join("\n").trim();
  if (text === "" || NO_CHANGE.test(text)) return null;
  return text;
}

function renderInline(parts: Inline[]): ReactNode[] {
  return parts.map((p, i) => {
    switch (p.kind) {
      case "bold":
        return <strong key={i}>{p.text}</strong>;
      case "code":
        return <code key={i}>{p.text}</code>;
      case "link":
        return (
          <span key={i} className="release-notes__link" title={p.url ?? undefined}>
            {p.text}
          </span>
        );
      default:
        return p.text;
    }
  });
}

/** Renders the notes of one version. The version title itself is the caller's job. */
export function ReleaseNotes({ body }: { body: string }) {
  const blocks = parseNotes(body);
  return (
    <div className="release-notes">
      {blocks.map((b, i) => {
        if (b.type === "heading") {
          const Tag = b.level === 1 ? "h4" : "h5";
          return (
            <Tag key={i} className="release-notes__heading">
              {renderInline(b.inline)}
            </Tag>
          );
        }
        if (b.type === "list") {
          return (
            <ul key={i} className="release-notes__list">
              {b.items.map((item, j) => (
                <li key={j}>
                  {renderInline(item.inline)}
                  {item.children.length > 0 && (
                    <ul>
                      {item.children.map((c, k) => (
                        <li key={k}>{renderInline(c)}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          );
        }
        return <p key={i}>{renderInline(b.inline)}</p>;
      })}
    </div>
  );
}
