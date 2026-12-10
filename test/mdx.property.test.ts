/**
 * Property tests for the MDX converter: documents the editor can produce
 * must survive a save and a reload. The fixtures cover syntax the parser
 * reads; these cover what the serializer writes for arbitrary editor content.
 */
import fc from "fast-check";
import * as prettier from "prettier";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEntry, serializeEntry } from "../src/core/entries.js";
import { keepDocument, parseMdx, serializeMdx } from "../src/mdx/index.js";
import type { PMMark, PMNode } from "../src/mdx/types.js";

// More runs locally with FC_RUNS=10000 pnpm test. A case takes a few
// milliseconds, so allow for that past the default 5 s timeout.
const runs = Number(process.env.FC_RUNS) || 200;
fc.configureGlobal({ numRuns: runs });
vi.setConfig({ testTimeout: Math.max(5_000, runs * 20) });

type Format = "md" | "mdx";

// ------------------------------------------------------------ generators

/** Characters that mean something to Markdown, MDX or GFM, plus filler. */
const CHARS = [
  ..."aaaabbc  ",
  ..."*_`~#>-+=.!|\\[](){}<>&:/@",
  ..."19",
  "é",
  "\t",
];

const textArb = fc
  .array(fc.constantFrom(...CHARS), { minLength: 1, maxLength: 8 })
  .map((cs) => cs.join(""));

const SIMPLE_MARKS = [
  "bold",
  "italic",
  "strike",
  "underline",
  "small",
  "superscript",
  "subscript",
] as const;

/** URLs and titles: plain ones, and ones with Markdown's delimiters in them. */
const urlArb = fc.oneof(
  fc.constantFrom(
    "https://example.org",
    "/about",
    "a b",
    "x)y",
    "../img/a (1).png",
    "<x>",
    "./a_b*c.png",
    "#top",
  ),
  fc.stringMatching(/^[a-z./ ()<>_*#?&=-]{1,10}$/),
);
const titleArb = fc.option(
  fc.oneof(fc.constantFrom('say "hi"', "it's (here)"), textArb),
  { nil: null },
);

const markArb: fc.Arbitrary<PMMark> = fc.oneof(
  fc.constantFrom(...SIMPLE_MARKS).map((type) => ({ type })),
  fc
    .record({ href: urlArb, title: titleArb })
    .map((attrs) => ({ type: "link", attrs })),
  fc
    .constantFrom("lead", "text-red")
    .map((cls) => ({ type: "textClass", attrs: { class: cls } })),
);

/** A set of marks as the editor would hold it: code excludes every other mark. */
const marksArb: fc.Arbitrary<PMMark[]> = fc.oneof(
  { weight: 1, arbitrary: fc.constant<PMMark[]>([{ type: "code" }]) },
  {
    weight: 6,
    arbitrary: fc.uniqueArray(markArb, {
      maxLength: 3,
      selector: (m) => m.type,
    }),
  },
);

const textNodeArb = fc
  .record({ text: textArb, marks: marksArb })
  .map(({ text, marks }): PMNode => ({
    type: "text",
    text,
    ...(marks.length ? { marks } : {}),
  }));

const imageArb = fc
  .record({
    src: urlArb,
    alt: fc.option(textArb, { nil: null }),
    title: titleArb,
    // A linked image, say. Code marks only text.
    marks: marksArb.filter((ms) => !ms.some((m) => m.type === "code")),
  })
  .map(({ marks, ...attrs }): PMNode => ({
    type: "image",
    attrs,
    ...(marks.length ? { marks } : {}),
  }));

/** Strings that mean something to JSX, MDX, HTML or JavaScript. */
const propStringArb = fc.constantFrom(
  "a &amp; b",
  "&#38;",
  "line\nbreak",
  "{x}",
  "</Abbr>",
  "`tick`",
  'it\'s "so"',
  "\u2028",
  "a\\b",
  "${x}",
  "<!-- c -->",
);

/** Component props: anything JSON can hold, keyed by attribute-like names. */
const propsArb = fc.dictionary(
  fc.constantFrom("title", "count", "data-id", "items", "open"),
  fc.oneof(
    fc.jsonValue({ maxDepth: 2 }),
    fc.jsonValue({ maxDepth: 1, stringUnit: "grapheme" }),
    propStringArb,
    fc.array(propStringArb, { maxLength: 2 }),
  ),
  { maxKeys: 3 },
);

/** Adjacent text with the same marks is one node, as ProseMirror keeps it. */
function mergeText(nodes: PMNode[]): PMNode[] {
  return nodes.reduce<PMNode[]>((out, node) => {
    const prev = out.at(-1);
    if (
      prev?.type === "text" &&
      node.type === "text" &&
      JSON.stringify(prev.marks) === JSON.stringify(node.marks)
    )
      out[out.length - 1] = { ...prev, text: prev.text! + node.text! };
    else out.push(node);
    return out;
  }, []);
}

/** A component in running text (`<Abbr title="…">EHV</Abbr>`), MDX only. */
const inlineComponentArb = fc
  .record({
    name: fc.constantFrom("Abbr", "Badge"),
    props: propsArb,
    content: fc.option(
      fc
        .array(textNodeArb, { minLength: 1, maxLength: 3 })
        .map(mergeText)
        // KNOWN: as for a paragraph below, an element of only whitespace
        // reads back empty.
        .filter((content) => content.some((n) => /\S/.test(n.text ?? ""))),
      { nil: undefined },
    ),
  })
  .map(({ name, props, content }): PMNode => ({
    type: "mdxInlineComponent",
    attrs: { name, props, spreads: [], hasChildren: Boolean(content) },
    content: content ?? [],
  }));

const inlinesArb = (format: Format) =>
  fc
    .array(
      fc.oneof(
        { weight: 6, arbitrary: textNodeArb },
        {
          weight: 1,
          arbitrary: fc.constant<PMNode>({ type: "hardBreak" }),
        },
        { weight: 1, arbitrary: imageArb },
        {
          weight: format === "mdx" ? 1 : 0,
          arbitrary: inlineComponentArb,
        },
      ),
      { minLength: 1, maxLength: 6 },
    )
    .map(mergeText);

const paragraphArb = (format: Format) =>
  inlinesArb(format)
    // KNOWN: MDX drops the content of an element that holds only whitespace,
    // so a paragraph of nothing but a styled space reads back as an empty
    // component.
    .filter((content) =>
      content.some(
        (n) => n.type !== "hardBreak" && !/^\s*$/.test(n.text ?? "x"),
      ),
    )
    // By design, MDX reads a paragraph of nothing but components (and
    // breaks, written as `<br />`) as those on their own, blocks.
    .filter((content) =>
      content.some((n) => n.type === "image" || /\S/.test(n.text ?? "")),
    )
    .map((content): PMNode => ({ type: "paragraph", content }));

const headingArb = (format: Format) =>
  fc
    .record({
      level: fc.integer({ min: 1, max: 4 }),
      content: inlinesArb(format),
    })
    .map(({ level, content }): PMNode => ({
      type: "heading",
      attrs: { level },
      content,
    }));

const codeBlockArb = fc
  .record({
    language: fc.constantFrom(null, "js"),
    text: fc
      .array(fc.constantFrom(..."ab `~\n<{"), { minLength: 1, maxLength: 12 })
      .map((cs) => cs.join("")),
  })
  .map(({ language, text }): PMNode => ({
    type: "codeBlock",
    attrs: { language, meta: null },
    content: [{ type: "text", text }],
  }));

const componentArb = fc
  .record({
    name: fc.constantFrom("Callout", "Figure"),
    props: propsArb,
    content: fc.option(
      fc.array(paragraphArb("mdx"), { minLength: 1, maxLength: 2 }),
      { nil: undefined },
    ),
  })
  .map(({ name, props, content }): PMNode => ({
    type: "mdxComponent",
    attrs: { name, props, spreads: [], hasChildren: Boolean(content) },
    content: content ?? [],
  }));

function escapedPipeInCode(n: PMNode): boolean {
  if (n.marks?.some((m) => m.type === "code") && /\\\|/.test(n.text ?? ""))
    return true;
  return (n.content ?? []).some(escapedPipeInCode);
}

const cellArb = (format: Format, type: string) =>
  inlinesArb(format)
    // A table trims the whitespace around a cell's content.
    .filter((content) => {
      const text = content.map((n) => n.text ?? "").join("");
      return text === text.trim();
    })
    // KNOWN: mdast-util-gfm-table writes `\|` in inline code in a cell as
    // `\\|`, and micromark ends the cell at that pipe.
    .filter((content) => !content.some(escapedPipeInCode))
    .map((content): PMNode => ({
      type,
      attrs: { align: null },
      content: [{ type: "paragraph", content }],
    }));

const tableArb = (format: Format) =>
  fc
    .record({
      columns: fc.integer({ min: 1, max: 3 }),
      rows: fc.integer({ min: 0, max: 2 }),
    })
    .chain(({ columns, rows }) =>
      fc.tuple(
        fc.array(cellArb(format, "tableHeader"), {
          minLength: columns,
          maxLength: columns,
        }),
        fc.array(
          fc.array(cellArb(format, "tableCell"), {
            minLength: columns,
            maxLength: columns,
          }),
          { minLength: rows, maxLength: rows },
        ),
      ),
    )
    .map(([header, body]): PMNode => ({
      type: "table",
      content: [header, ...body].map((content) => ({
        type: "tableRow",
        content,
      })),
    }));

/** Blocks at any depth; an MDX document also holds components. */
const blockArb = (format: Format) =>
  fc.letrec<{ block: PMNode }>((tie) => ({
    block: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      { weight: 6, arbitrary: paragraphArb(format) },
      { weight: 2, arbitrary: headingArb(format) },
      { weight: 1, arbitrary: codeBlockArb },
      { weight: 1, arbitrary: fc.constant({ type: "horizontalRule" }) },
      { weight: 1, arbitrary: tableArb(format) },
      { weight: format === "mdx" ? 1 : 0, arbitrary: componentArb },
      {
        weight: 1,
        arbitrary: fc
          .array(tie("block"), { minLength: 1, maxLength: 3 })
          .map((content) => ({ type: "blockquote", content })),
      },
      {
        weight: 2,
        arbitrary: fc
          .record({
            ordered: fc.boolean(),
            spread: fc.boolean(),
            items: fc.array(
              fc
                .array(tie("block"), { minLength: 1, maxLength: 2 })
                // KNOWN: mdast-util-to-markdown writes an item that starts
                // with a rule with the other bullet (`* ---`), so a list
                // after it, which also switches bullets, joins it.
                .filter((blocks) => blocks[0].type !== "horizontalRule"),
              { minLength: 1, maxLength: 3 },
            ),
          })
          .map(({ ordered, spread, items }) => ({
            type: ordered ? "orderedList" : "bulletList",
            attrs: ordered ? { start: 1, spread } : { spread },
            content: items.map((content) => ({
              type: "listItem",
              attrs: {},
              content,
            })),
          })),
      },
    ),
  })).block;

const docArb = (format: Format) =>
  fc
    .array(blockArb(format), { minLength: 1, maxLength: 4 })
    .map((content): PMNode => ({ type: "doc", content }))
    .filter((doc) => !listInQuote(doc));

const docArbs = { md: docArb("md"), mdx: docArb("mdx") };

/**
 * KNOWN: micromark misjudges a list's looseness inside a blockquote: a
 * blank line between items can leave it tight (`> - - a\n>\n> - b`) and
 * one after it can make it loose (`> - a\n>\n> * b`), so a list there may
 * be written loose and read back tight, or the other way round.
 */
function listInQuote(node: PMNode, quoted = false): boolean {
  if (quoted && (node.type === "bulletList" || node.type === "orderedList"))
    return true;
  return (node.content ?? []).some((n) =>
    listInQuote(n, quoted || node.type === "blockquote"),
  );
}

// ------------------------------------------------------------ comparison

/**
 * What a save must keep: the blocks, and for each run of inline content
 * every character with the marks on it. Marks on a hard break, and empty or
 * break-only paragraphs, are dropped by design (see serialize.ts).
 */
function essence(node: PMNode, format: Format): unknown {
  if (node.type === "codeBlock")
    return ["code", (node.content ?? []).map((t) => t.text).join("")];
  if (node.type === "paragraph" || node.type === "heading") {
    return [node.type, node.attrs?.level ?? null, inlineEssence(node, format)];
  }
  if (node.type === "mdxComponent")
    return [
      node.type,
      node.attrs?.name,
      // As JSON, which has no -0.
      JSON.stringify(node.attrs?.props),
      (node.content ?? []).map((n) => essence(n, format)),
    ];
  const content = (node.content ?? [])
    .filter((n) => !isEmptyParagraph(n))
    .map((n) => essence(n, format));
  return [node.type, content];
}

/** Each character of inline content with its marks, and each other inline node. */
function inlineEssence(node: PMNode, format: Format): string[] {
  const chars: string[] = [];
  for (const n of node.content ?? []) {
    if (n.type === "mdxInlineComponent") {
      chars.push(
        `<${n.attrs?.name} ${JSON.stringify(n.attrs?.props)}>`,
        ...inlineEssence(n, format),
        "</>",
      );
      continue;
    }
    // A Markdown file writes a break that cannot be a backslash as raw
    // `<br>`, which reads back as raw HTML outside headings and cells.
    if (n.type === "hardBreak" || isHtmlBreak(n)) chars.push("⏎");
    else if (n.type === "image")
      // No alt text is written, and read back, as an empty one.
      chars.push(
        `img ${JSON.stringify({ ...n.attrs, alt: n.attrs?.alt ?? "" })} ${marksOf(n, format)}`,
      );
    else for (const c of n.text ?? "") chars.push(`${c} ${marksOf(n, format)}`);
  }
  return chars;
}

/**
 * Marks written as HTML tags in a Markdown file are read back as raw HTML
 * around the text, not as marks (a known gap, see mdx.test.ts), so only the
 * text is compared there.
 */
const HTML_MARKS = new Set([
  "underline",
  "small",
  "superscript",
  "subscript",
  "textClass",
]);

function marksOf(node: PMNode, format: Format) {
  return (node.marks ?? [])
    .filter((m) => format === "mdx" || !HTML_MARKS.has(m.type))
    .map(markName)
    .sort()
    .join(",");
}

function markName(m: PMMark) {
  return m.attrs ? `${m.type}(${JSON.stringify(m.attrs)})` : m.type;
}

function isHtmlBreak(n: PMNode) {
  return n.type === "rawInlineHtml" && n.attrs?.value === "<br>";
}

function isEmptyParagraph(n: PMNode) {
  return (
    n.type === "paragraph" &&
    (n.content ?? []).every((c) => c.type === "hardBreak")
  );
}

function save(doc: PMNode, format: Format) {
  return serializeMdx(doc, { format });
}

function load(source: string, format: Format) {
  return parseMdx(source, { format }).doc;
}

// ------------------------------------------------------------ properties

/**
 * KNOWN: in Markdown, mdast-util-to-markdown escapes a `<` only before what
 * could start a tag, but an email autolink's local part may begin with a
 * digit or punctuation, a backtick included, so text such as `<1@a>`, or `<`
 * before inline code `` `a@b.c>` ``, reads back as a mailto link.
 */
function autolinkHazard(source: string, format: Format) {
  return format === "md" && /<[^\s<>]*@/.test(source);
}

/**
 * KNOWN: mdast-util-to-markdown writes a letter next to a delimiter as a
 * character reference (`~~a~~&#x61;`), then judges the `_` or `*` after it
 * as if a letter preceded it. In the source a `;` does, so it can open
 * emphasis (`&#x61;_a … _`); across an element, MDX cannot parse the file.
 */
function entityHazard(source: string) {
  return /&#x[0-9a-f]+;[_*]/i.test(source);
}

function knownHazard(source: string, format: Format) {
  return autolinkHazard(source, format) || entityHazard(source);
}

describe.each<Format>(["mdx", "md"])("%s save and reload", (format) => {
  it("writes a file that saves back unchanged", () => {
    fc.assert(
      fc.property(docArbs[format], (doc) => {
        const once = save(doc, format);
        fc.pre(!knownHazard(once, format));
        expect(save(load(once, format), format)).toBe(once);
      }),
    );
  });

  it("keeps every block, character and mark", () => {
    fc.assert(
      fc.property(docArbs[format], (doc) => {
        const once = save(doc, format);
        fc.pre(!knownHazard(once, format));
        expect(essence(load(once, format), format)).toEqual(
          essence(doc, format),
        );
      }),
    );
  });
});

/**
 * What formatting may change: runs of whitespace, which Prettier collapses
 * and trims, and code, which it formats.
 */
function formattable(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  if (value[0] === "code") return ["code"];
  if (value.every((v) => typeof v === "string")) {
    const tokens = value.map((t) => t.replace(/^\s(?= )/, " "));
    const out = tokens.filter(
      (t, i) => !(t.startsWith("  ") && tokens[i - 1] === t),
    );
    while (out[0]?.startsWith("  ")) out.shift();
    while (out.at(-1)?.startsWith("  ")) out.pop();
    return out;
  }
  return value.map(formattable);
}

describe.each<Format>(["mdx", "md"])("%s save through Prettier", (format) => {
  const filepath = `entry.${format}`;
  // Prettier takes a few times as long as the rest of a case.
  const numRuns = Math.ceil(runs / 4);
  /** The file as the control panel saves it, with no frontmatter fields. */
  const saveFormatted = async (doc: PMNode) => {
    const text = serializeEntry(format, { data: {}, body: save(doc, format) });
    const formatted = await prettier.format(text, { filepath });
    return keepDocument(text, formatted, format);
  };
  const loadFile = (text: string) =>
    load(parseEntry(format, text).body, format);
  // keepDocument warns when it keeps a body as written. Restored after each
  // test, a failing one too.
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the document", async () => {
    await fc.assert(
      fc.asyncProperty(docArbs[format], async (doc) => {
        fc.pre(!knownHazard(save(doc, format), format));
        const saved = await saveFormatted(doc);
        expect(formattable(essence(loadFile(saved), format))).toEqual(
          formattable(essence(doc, format)),
        );
      }),
      { numRuns },
    );
  });

  it("saves the formatted file back unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(docArbs[format], async (doc) => {
        fc.pre(!knownHazard(save(doc, format), format));
        const saved = await saveFormatted(doc);
        // KNOWN: Prettier sizes a table column by a cell's text before it
        // collapses a run of whitespace in it, so formatting its own output
        // can change it again.
        fc.pre((await prettier.format(saved, { filepath })) === saved);
        expect(await saveFormatted(loadFile(saved))).toBe(saved);
      }),
      { numRuns },
    );
  });
});
