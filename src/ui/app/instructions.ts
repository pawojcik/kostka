// The small text format of a tutorial step's instructions (extend/tutorial.ts, Step),
// turned into blocks the Learn tab draws. It is a sliver of Markdown, enough for
// instructions and no more:
//
// - a line "## <title>" is a heading;
// - lines between a line "```" (or "```ts") and the next line "```" are a block of
//   code, kept as written, blank lines included;
// - other lines group into paragraphs at blank lines; a paragraph whose lines all
//   start with "- " is a list, one item per line;
// - in a heading, a paragraph or an item, text between backticks is inline code.
//
// A block of code that is never closed runs to the end of the text, so a missing
// "```" shows up as code rather than vanishing.

/** One block of instructions, in the order the text has them. */
export type Block =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "list"; readonly items: readonly string[] }
  | { readonly kind: "code"; readonly text: string };

/** A run of text, inline code or not. */
export interface Span {
  readonly code: boolean;
  readonly text: string;
}

const FENCE = /^```[a-z]*$/;

/** The blocks of `text`, as the header says. */
export function parseInstructions(text: string): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length === 0) return;
    blocks.push(lines.every((l) => l.startsWith("- "))
      ? { kind: "list", items: lines.map((l) => l.slice(2)) }
      : { kind: "paragraph", text: lines.join(" ") });
    lines = [];
  };
  const all = text.split("\n");
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!.trimEnd();
    if (FENCE.test(line.trim())) {
      flush();
      const code: string[] = [];
      for (i++; i < all.length && all[i]!.trim() !== "```"; i++) code.push(all[i]!);
      blocks.push({ kind: "code", text: code.join("\n") });
    } else if (line.startsWith("## ")) {
      flush();
      blocks.push({ kind: "heading", text: line.slice(3).trim() });
    } else if (line.trim() === "") {
      flush();
    } else {
      lines.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/** `text` split at backticks: every other span is inline code. A backtick with no
 * partner is kept as text. */
export function inlineSpans(text: string): Span[] {
  const parts = text.split("`");
  // an even count of parts means an odd count of backticks: the last one has no
  // partner, so it and the text after it are plain text
  const unpaired = parts.length % 2 === 0 ? parts.splice(parts.length - 2).join("`") : null;
  const spans = parts.map((t, i) => ({ code: i % 2 === 1, text: t }));
  if (unpaired !== null) spans.push({ code: false, text: unpaired });
  return spans.filter((s) => s.text !== "");
}
