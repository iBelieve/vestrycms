/**
 * Moving a document to another folder (renaming its entry) keeps every
 * relative reference in it pointing at the same file.
 */
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { fields } from "../src/config/index.js";
import type { ComponentConfig } from "../src/config/types.js";
import { dirname, relativePath, resolveRelative } from "../src/core/paths.js";
import { parseMdx, serializeMdx } from "../src/mdx/index.js";
import type { PMNode } from "../src/mdx/types.js";
import { componentRegistry } from "../src/ui/components/editor/component-props.js";
import { rebaseMarkdown } from "../src/ui/components/editor/rebase.js";

// A case parses and writes a document four times, a few milliseconds.
const runs = Number(process.env.FC_RUNS) || 200;
fc.configureGlobal({ numRuns: runs });
vi.setConfig({ testTimeout: Math.max(5_000, runs * 10) });

const components: Record<string, ComponentConfig> = {
  Shot: {
    import: "@/components/Shot.astro",
    props: {
      src: fields.image({ directory: "src/assets" }),
      files: fields.array(fields.file({ directory: "public/files" })),
    },
  },
};

const segment = fc.constantFrom("a", "b", "docs", "guides", "2026");
const dirArb = fc
  .array(segment, { maxLength: 3 })
  .map((s) => ["src", "content", ...s].join("/"));
const entryArb = fc
  .tuple(dirArb, fc.constantFrom("intro.mdx", "x.mdx"))
  .map(([d, f]) => `${d}/${f}`);
/** A file in the repository a document may refer to. */
const targetArb = fc
  .tuple(
    fc.constantFrom("src/assets", "src/content", "src/content/docs", "public"),
    fc.array(segment, { maxLength: 2 }),
    fc.constantFrom("p.png", "a b.jpg", "(1).pdf"),
  )
  .map(([root, s, f]) => [root, ...s, f].join("/"));

/** A reference to a target: relative to the entry, or one that never moves. */
type Ref = { target: string } | { fixed: string };
const refArb: fc.Arbitrary<Ref> = fc.oneof(
  { weight: 4, arbitrary: targetArb.map((target) => ({ target })) },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom("/images/a.png", "https://example.org/a.png")
      .map((fixed) => ({ fixed })),
  },
);

const write = (ref: Ref, file: string) =>
  "fixed" in ref ? ref.fixed : relativePath(dirname(file), ref.target);

/** The images and props of a document, as the editor would hold them. */
function documentFor(refs: Ref[], file: string): PMNode {
  const [first, ...rest] = refs.map((r) => write(r, file));
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          { type: "image", attrs: { src: first, alt: "A", title: null } },
        ],
      },
      {
        type: "mdxComponent",
        attrs: {
          name: "Shot",
          props: { src: first, files: rest },
          spreads: [],
          hasChildren: false,
        },
        content: [],
      },
    ],
  };
}

/** Every reference in a document, as the files they name from `file`. */
function namedFiles(source: string, file: string): string[] {
  const out: string[] = [];
  const read = (value: string) =>
    out.push(
      value.startsWith(".") ? resolveRelative(dirname(file), value) : value,
    );
  const walk = (node: PMNode) => {
    if (node.type === "image") read(String(node.attrs?.src));
    if (node.type === "mdxComponent") {
      const props = node.attrs?.props as { src: string; files: string[] };
      [props.src, ...props.files].forEach(read);
    }
    node.content?.forEach(walk);
  };
  walk(parseMdx(source, { format: "mdx" }).doc);
  return out;
}

describe("moving a document", () => {
  it("keeps each reference naming the same file, there and back", () => {
    fc.assert(
      fc.property(
        fc.array(refArb, { minLength: 1, maxLength: 3 }),
        entryArb,
        entryArb,
        (refs, from, to) => {
          const source = serializeMdx(documentFor(refs, from), {
            format: "mdx",
            components: componentRegistry(components),
          });
          const move = (text: string, a: string, b: string) =>
            rebaseMarkdown(text, { format: "mdx", from: a, to: b, components });
          const moved = move(source, from, to);
          expect(namedFiles(moved, to)).toEqual(namedFiles(source, from));
          expect(move(moved, to, from)).toBe(source);
        },
      ),
    );
  });
});
