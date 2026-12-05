/**
 * The site's text decorations, found in a headless editor's document: what
 * they style, and that the saved MDX does not change.
 */
import { Editor } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import type { TextDecorationConfig } from "../src/config/types.js";
import { parseMdx, serializeMdx } from "../src/mdx/index.js";
import type { PMNode } from "../src/mdx/types.js";
import { editorExtensions } from "../src/ui/components/editor/schema.js";
import {
  decoratedRanges,
  textDecorationsKey,
} from "../src/ui/components/editor/text-decorations.js";

const lord = {
  lord: { pattern: "(?<=L)ORD", css: "font-variant: small-caps" },
};

function decorated(
  source: string,
  decorations: Record<string, TextDecorationConfig> = lord,
) {
  const editor = new Editor({
    element: null,
    extensions: editorExtensions({ textDecorations: decorations }),
    content: parseMdx(source).doc,
  });
  const { doc } = editor.state;
  return {
    editor,
    texts: decoratedRanges(doc, decorations).map((r) =>
      doc.textBetween(r.from, r.to),
    ),
    mdx: () => serializeMdx(editor.getJSON() as PMNode),
  };
}

describe("text decorations", () => {
  it("styles every match, in nested blocks and marks too", () => {
    const { texts } = decorated(
      "The LORD is my shepherd. **LORD**, hear.\n\n<Note>\n\nPraise the LORD.\n\n</Note>\n",
    );
    expect(texts).toEqual(["ORD", "ORD", "ORD"]);
  });

  it("leaves code alone", () => {
    const { texts } = decorated(
      "`LORD` in code\n\n```\nLORD\n```\n\nbut LORD here\n",
    );
    expect(texts).toEqual(["ORD"]);
  });

  it("shows them without changing the text, and follows edits", () => {
    const source = "The LORD is my shepherd.\n";
    const { editor, mdx } = decorated(source);
    expect(mdx()).toBe(source);
    // A headless editor has no view, so its state has no plugins.
    let state = EditorState.create({
      doc: editor.state.doc,
      plugins: editor.extensionManager.plugins,
    });
    const shown = () =>
      textDecorationsKey
        .getState(state)
        ?.find()
        .map((d) => state.doc.textBetween(d.from, d.to));
    expect(shown()).toEqual(["ORD"]);
    state = state.apply(state.tr.insertText("LORD ", 1));
    expect(shown()).toEqual(["ORD", "ORD"]);
    state = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, 3)),
    );
    expect(shown()).toEqual(["ORD", "ORD"]);
  });

  it("finds nothing without decorations", () => {
    expect(decorated("The LORD\n", {}).texts).toEqual([]);
  });

  it("applies several decorations and flags", () => {
    const { texts } = decorated("Amen and amen.\n", {
      amen: { pattern: "amen", flags: "i", css: "font-weight: bold" },
    });
    expect(texts).toEqual(["Amen", "amen"]);
  });
});
