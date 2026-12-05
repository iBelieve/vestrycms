// @vitest-environment jsdom
/**
 * Blocks with a `frame`: drawn as the site draws them, with a bar for their
 * name, settings, removal and dragging, and the site's text decorations.
 */
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fields } from "../../src/config/index.js";
import type { EditorEnv } from "../../src/ui/components/editor/EditorContext.js";
import { frameFooterText } from "../../src/ui/components/editor/NodeViews.js";
import { RichTextEditor } from "../../src/ui/components/editor/RichTextEditor.js";

const passageFrame = {
  css: "background: #f5f5f4; padding: 16px",
  footer: {
    text: "Open {reference} in the reader",
    icon: "square-arrow-out-up-right",
    when: "reference",
    css: "justify-content: flex-end",
  },
};

const env: EditorEnv = {
  components: {
    Passage: {
      label: "Custom passage",
      icon: "book-marked",
      children: true,
      props: { reference: fields.text() },
      frame: passageFrame,
    },
    Center: {
      label: "Centered text",
      children: true,
      frame: { css: "text-align: center" },
    },
  },
  textDecorations: {
    lord: { pattern: "(?<=L)ORD", css: "font-variant: small-caps" },
  },
  toRepoPath: () => null,
  toDocPath: (p) => p,
};

function open(value: string) {
  const onChange = vi.fn();
  render(
    <RichTextEditor
      value={value}
      onChange={onChange}
      env={env}
      components={["Passage", "Center"]}
    />,
  );
  const editor = () =>
    (document.querySelector(".ProseMirror") as HTMLElement & { editor: Editor })
      .editor;
  return {
    editor,
    reports: (pattern: RegExp | string) =>
      waitFor(() => expect(onChange.mock.lastCall?.[0]).toMatch(pattern)),
  };
}

afterEach(cleanup);

const live = (label: string) =>
  screen
    .getByText(label, { selector: ".v-live__name" })
    .closest(".v-live") as HTMLElement;

describe("live blocks", () => {
  it("draws the content in the site's frame, with a footer from its settings", async () => {
    const user = userEvent.setup();
    const ed = open(
      '<Passage reference="John 3:16">\n\nFor God so loved the world.\n\n</Passage>\n',
    );
    await screen.findByText("For God so loved the world.");
    const block = live("Custom passage");
    expect(block.querySelector(".v-block__header")).toBeNull();
    const frame = block.querySelector(".v-live__frame") as HTMLElement;
    expect(frame.style.padding).toBe("16px");
    expect(frame.style.background).toContain("rgb(245, 245, 244)");
    expect(
      within(frame).getByText("Open John 3:16 in the reader").style
        .justifyContent,
    ).toBe("flex-end");

    await user.click(within(block).getByTitle("Edit settings"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Custom passage settings")).toBeTruthy();
    const reference = within(dialog).getByLabelText("Reference");
    await user.clear(reference);
    await user.type(reference, "John 1:1");
    await ed.reports('<Passage reference="John 1:1">');
    expect(within(frame).getByText("Open John 1:1 in the reader")).toBeTruthy();
    await user.clear(reference);
    await waitFor(() =>
      expect(frame.querySelector(".v-live__footer")).toBeNull(),
    );
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(within(block).getByTitle("Remove block"));
    await ed.reports(/^\n?$/);
  });

  it("has no settings button for a block without settings", async () => {
    open("<Center>\n\nMiddle\n\n</Center>\n");
    await screen.findByText("Middle");
    const block = live("Centered text");
    expect(within(block).queryByTitle("Edit settings")).toBeNull();
    expect(within(block).getByTitle("Remove block")).toBeTruthy();
    expect(
      (block.querySelector(".v-live__frame") as HTMLElement).style.textAlign,
    ).toBe("center");
  });

  it("marks the block the caret is in", async () => {
    const ed = open("Before\n\n<Center>\n\nMiddle\n\n</Center>\n");
    await screen.findByText("Middle");
    const block = live("Centered text");
    expect(block.classList.contains("is-active")).toBe(false);
    // "Before" is a paragraph of 8 positions; the block opens at 8 and its
    // paragraph at 9, so "Middle" starts at 10.
    act(() => void ed.editor().commands.setTextSelection(12));
    await waitFor(() =>
      expect(block.classList.contains("is-active")).toBe(true),
    );
    act(() => void ed.editor().commands.setTextSelection(2));
    await waitFor(() =>
      expect(block.classList.contains("is-active")).toBe(false),
    );
  });

  it("styles the site's text decorations without changing the text", async () => {
    const ed = open("<Center>\n\nThe LORD is good.\n\n</Center>\n");
    await screen.findByText("is good.", { exact: false });
    const styled = document.querySelector(
      '[data-text-decoration="lord"]',
    ) as HTMLElement;
    expect(styled.textContent).toBe("ORD");
    expect(styled.style.fontVariant).toBe("small-caps");
    // The block opens at 0 and its paragraph at 1: its text starts at 2.
    act(() => void ed.editor().commands.insertContentAt(2, "x"));
    await ed.reports("<Center>\n\nxThe LORD is good.");
  });
});

describe("frameFooterText", () => {
  it("fills the text from the settings, unless the one it needs is empty", () => {
    expect(frameFooterText(passageFrame, { reference: "Ps 23" })).toBe(
      "Open Ps 23 in the reader",
    );
    for (const reference of [undefined, "", "  "])
      expect(frameFooterText(passageFrame, { reference })).toBeNull();
    expect(frameFooterText({ css: "x: y" }, {})).toBeNull();
    expect(frameFooterText({ footer: { text: "Always" } }, {})).toBe("Always");
  });
});
