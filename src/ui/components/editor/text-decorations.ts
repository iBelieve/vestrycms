import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { decorationRegExp } from "../../../config/decorations.js";
import type { TextDecorationConfig } from "../../../config/types.js";

/** A stretch of the document to style: `from` and `to` are positions. */
export interface DecoratedRange {
  from: number;
  to: number;
  /** The decoration's key in the config. */
  name: string;
  css: string;
}

/**
 * Where the site's text decorations fall in `doc`: every match of each
 * pattern within a text node, except in code (a code block or code mark),
 * which the site leaves alone too.
 */
export function decoratedRanges(
  doc: PMNode,
  decorations: Record<string, TextDecorationConfig>,
): DecoratedRange[] {
  const patterns = Object.entries(decorations).map(
    ([name, d]) => [name, decorationRegExp(d), d.css] as const,
  );
  if (patterns.length === 0) return [];
  const ranges: DecoratedRange[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (!node.isText || !node.text) return true;
    if (node.marks.some((m) => m.type.spec.code)) return false;
    for (const [name, re, css] of patterns) {
      re.lastIndex = 0;
      for (const match of node.text.matchAll(re)) {
        if (match[0].length === 0) continue;
        const from = pos + match.index;
        ranges.push({ from, to: from + match[0].length, name, css });
      }
    }
    return false;
  });
  return ranges;
}

/** The plugin's state is the decorations it shows. */
export const textDecorationsKey = new PluginKey<DecorationSet>(
  "vestryTextDecorations",
);

function decorationSet(
  doc: PMNode,
  decorations: Record<string, TextDecorationConfig>,
): DecorationSet {
  return DecorationSet.create(
    doc,
    decoratedRanges(doc, decorations).map((r) =>
      Decoration.inline(r.from, r.to, {
        style: r.css,
        "data-text-decoration": r.name,
      }),
    ),
  );
}

/**
 * Styles text as the site does when it renders (the site's
 * `textDecorations`), without changing the document.
 */
export const TextDecorations = Extension.create<{
  decorations: Record<string, TextDecorationConfig>;
}>({
  name: "textDecorations",
  addOptions() {
    return { decorations: {} };
  },
  addProseMirrorPlugins() {
    const { decorations } = this.options;
    if (Object.keys(decorations).length === 0) return [];
    return [
      new Plugin<DecorationSet>({
        key: textDecorationsKey,
        state: {
          init: (_, state) => decorationSet(state.doc, decorations),
          apply: (tr, old) =>
            tr.docChanged ? decorationSet(tr.doc, decorations) : old,
        },
        props: {
          decorations: (state) => textDecorationsKey.getState(state),
        },
      }),
    ];
  },
});
