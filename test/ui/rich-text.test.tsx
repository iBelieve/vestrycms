// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import path from "node:path";
import { openPanel } from "./harness.js";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { collection, defineConfig, fields } from "../../src/config/index.js";
import type { ComponentConfig } from "../../src/config/types.js";
import type { EditorEnv } from "../../src/ui/components/editor/EditorContext.js";
import { RichTextEditor } from "../../src/ui/components/editor/RichTextEditor.js";
import { Modal } from "../../src/ui/components/ui.js";

// CodeMirror needs a real browser; a textarea stands in for it.
vi.mock("../../src/ui/components/fields/CodeInput.js", () => ({
  CodeInput: (props: { value: string; onChange: (v: string) => void }) => (
    <textarea
      aria-label="Code"
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    />
  ),
}));

const components: Record<string, ComponentConfig> = {
  Note: {
    label: "Note",
    icon: "info",
    description: "A boxed note",
    children: true,
  },
  Badge: { inline: true, children: "text" },
  Card: {
    description: "A card",
    props: {
      title: fields.text(),
      flag: fields.boolean(),
      hidden: fields.text({ hidden: true }),
    },
  },
  Gallery: { props: { items: fields.array(fields.text()) } },
};

const env: EditorEnv = {
  components,
  textStyles: { red: { label: "Red", class: "red", css: "color: red" } },
  toRepoPath: () => null,
  toDocPath: (p) => p,
};

/** Renders the editor on `value`; `output()` is the last MDX it reported. */
function open(
  value: string,
  props: Partial<Parameters<typeof RichTextEditor>[0]> = {},
) {
  const onChange = vi.fn();
  const view = render(
    <RichTextEditor value={value} onChange={onChange} env={env} {...props} />,
  );
  const editor = () =>
    (document.querySelector(".ProseMirror") as HTMLElement & { editor: Editor })
      .editor;
  return {
    view,
    onChange,
    editor,
    output: () => onChange.mock.lastCall?.[0] as string | undefined,
    /** Waits for the editor to report MDX matching `pattern`. */
    reports: (pattern: RegExp | string) =>
      waitFor(() => expect(onChange.mock.lastCall?.[0]).toMatch(pattern)),
  };
}

const tool = (label: string) => screen.getByRole("button", { name: label });

describe("the rich text editor", () => {
  it("formats text with the toolbar", { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    const ed = open("Hello world\n");
    await screen.findByText("Hello world");
    expect((tool("Undo") as HTMLButtonElement).disabled).toBe(true);

    act(() => void ed.editor().commands.selectAll());
    await user.click(tool("Bold"));
    await ed.reports("**Hello world**");
    expect(tool("Bold").classList.contains("is-active")).toBe(true);
    await user.click(tool("Bold"));
    for (const [label, mdx] of [
      ["Italic", "_Hello world_"],
      ["Strikethrough", "~~Hello world~~"],
      ["Underline", "<u>Hello world</u>"],
      ["Small text", "<small>Hello world</small>"],
      ["Superscript", "<sup>Hello world</sup>"],
      ["Subscript", "<sub>Hello world</sub>"],
      ["Inline code", "`Hello world`"],
    ] as const) {
      await user.click(tool(label));
      await ed.reports(mdx);
      await user.click(tool(label));
    }

    for (const [label, mdx] of [
      ["Heading 1", /^# Hello/],
      ["Heading 2", /^## Hello/],
      ["Heading 3", /^### Hello/],
      ["Bullet list", /^- Hello/],
      ["Numbered list", /^1\. Hello/],
      ["Quote", /^> Hello/],
      ["Code block", /^```\nHello/],
    ] as const) {
      await user.click(tool(label));
      await ed.reports(mdx);
      await user.click(tool("Undo"));
      await ed.reports(/^Hello world\n$/);
    }

    await user.click(tool("Divider"));
    await ed.reports("---");
    await user.click(tool("Undo"));
    await ed.reports(/^Hello world\n$/);
    await user.click(tool("Redo"));
    await ed.reports("---");
  });

  it("links text, and styles it", async () => {
    const user = userEvent.setup();
    const ed = open("Hello world\n");
    await screen.findByText("Hello world");
    act(() => void ed.editor().commands.selectAll());

    await user.click(tool("Link"));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(tool("Link"));
    await user.type(screen.getByLabelText("URL"), " /visit {Enter}");
    await ed.reports("[Hello world](/visit)");
    expect(tool("Remove link").classList.contains("is-active")).toBe(true);
    await user.click(tool("Remove link"));
    await ed.reports(/^Hello world\n$/);
    // An empty address takes a link away.
    act(() => void ed.editor().commands.selectAll());
    await user.click(tool("Link"));
    expect(screen.getByLabelText<HTMLInputElement>("URL").value).toBe("");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.queryByLabelText("URL")).toBeNull();

    act(() => void ed.editor().commands.selectAll());
    await user.click(screen.getByRole("button", { name: /Styles/ }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Red" }));
    await ed.reports('<span class="red">Hello world</span>');
    await user.click(screen.getByRole("button", { name: /Styles/ }));
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Red" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("inserts and edits tables", async () => {
    const user = userEvent.setup();
    const ed = open("Hello\n");
    await screen.findByText("Hello");
    await user.click(tool("Table"));
    expect(screen.queryByRole("button", { name: "Delete table" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Insert table" }));
    await ed.reports("| ");
    for (const item of [
      "Add row below",
      "Add column after",
      "Delete row",
      "Delete column",
      "Delete table",
    ]) {
      await user.click(tool("Table"));
      await user.click(screen.getByRole("button", { name: item }));
    }
    await ed.reports(/^Hello\n$/);
  });

  it("inserts components and edits their settings", async () => {
    const user = userEvent.setup();
    const ed = open("Hello\n", {
      components: ["Note", "Badge", "Card", "Gallery", "Missing"],
    });
    await screen.findByText("Hello");
    const insert = async (label: string) => {
      await user.click(screen.getByRole("button", { name: /Insert/ }));
      await user.click(
        screen.getByRole("button", { name: new RegExp(`^${label}`) }),
      );
    };

    await insert("Card");
    // A few simple settings start open.
    const card = await screen.findByText("Card", {
      selector: ".v-block__name",
    });
    const block = card.closest(".v-block") as HTMLElement;
    expect(within(block).getByText("A card")).toBeTruthy();
    await user.type(within(block).getByLabelText("Title"), "Hi");
    await ed.reports('<Card flag={false} title="Hi" />');
    await user.click(within(block).getByTitle("Hide settings"));
    expect(within(block).getByText('flag=false · title="Hi"')).toBeTruthy();
    await user.click(within(block).getByTitle("Edit settings"));
    await user.click(within(block).getByTitle("Remove block"));
    await ed.reports(/^Hello\n$/);

    // A list setting starts closed.
    await insert("Gallery");
    const gallery = (
      await screen.findByText("Gallery", { selector: ".v-block__name" })
    ).closest(".v-block") as HTMLElement;
    expect(gallery.classList.contains("is-collapsed")).toBe(true);

    await insert("Note");
    await ed.reports("<Note />");
    expect(
      screen.getByText("Note", { selector: ".v-block__name" }),
    ).toBeTruthy();

    await insert("Missing");
    await ed.reports("<Missing />");
    expect(screen.getByText("Unknown component with no props.")).toBeTruthy();

    await insert("Badge");
    await ed.reports("<Badge>text</Badge>");
    const badge = document.querySelector(".v-inline-component") as HTMLElement;
    fireEvent.doubleClick(badge);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Badge settings")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    fireEvent.doubleClick(badge);
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /Remove/,
      }),
    );
    await waitFor(() => expect(ed.output()).not.toContain("<Badge>"));
  });

  it("edits an item of a list setting", async () => {
    const ed = open('<Gallery items={["a"]} />\n');
    const gallery = (
      await screen.findByText("Gallery", { selector: ".v-block__name" })
    ).closest(".v-block") as HTMLElement;
    fireEvent.click(within(gallery).getByTitle("Edit settings"));
    fireEvent.change(within(gallery).getByDisplayValue("a"), {
      target: { value: "b" },
    });
    await ed.reports('<Gallery items={["b"]} />');
  });

  it("edits code it cannot show", async () => {
    const user = userEvent.setup();
    const ed = open(
      'export const x = 1\n\n<Mystery a="b" n={1 + 1} />\n\n{1 + 1}\n',
    );
    await screen.findByText("Module code");
    expect(screen.getByText("{1 + 1}")).toBeTruthy();

    // An unknown component's props are edited as code.
    const mystery = screen
      .getByText("Mystery", { selector: ".v-block__name" })
      .closest(".v-block") as HTMLElement;
    await user.click(within(mystery).getByTitle("Edit settings"));
    expect(within(mystery).getByText("unknown prop")).toBeTruthy();
    expect(within(mystery).getByText("expression")).toBeTruthy();
    const [a] = within(mystery).getAllByLabelText("Code");
    fireEvent.change(a, { target: { value: '"c"' } });
    await ed.reports('<Mystery a={"c"} n={1 + 1} />');

    // A raw expression opens to a text box.
    const expression = screen
      .getByText("Expression")
      .closest(".v-block") as HTMLElement;
    await user.click(within(expression).getByTitle("Edit"));
    fireEvent.change(within(expression).getByRole("textbox"), {
      target: { value: "2 + 2" },
    });
    await ed.reports("{2 + 2}");
    await user.click(within(expression).getByTitle("Collapse"));
    expect(within(expression).getByText("{2 + 2}")).toBeTruthy();
    await user.click(within(expression).getByTitle("Remove"));
    await waitFor(() => expect(ed.output()).not.toContain("{2 + 2}"));
  });

  it("switches to the source and back", async () => {
    const user = userEvent.setup();
    const ed = open("Hello\n");
    await screen.findByText("Hello");
    act(() => void ed.editor().commands.selectAll());
    await user.click(tool("Bold"));
    // Switching straight away reports the pending edit.
    await user.click(screen.getByTitle("Edit MDX source"));
    expect(ed.output()).toBe("**Hello**\n");
    await user.click(screen.getByTitle("Edit MDX source"));
    expect((tool("Bold") as HTMLButtonElement).disabled).toBe(true);
    ed.view.rerender(
      <RichTextEditor value="<Broken" onChange={ed.onChange} env={env} />,
    );
    await user.click(screen.getByTitle("Visual editor"));
    expect(screen.getByText(/Could not parse MDX/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "Fixed\n" },
    });
    expect(ed.output()).toBe("Fixed\n");
    ed.view.rerender(
      <RichTextEditor value={"Fixed\n"} onChange={ed.onChange} env={env} />,
    );
    await user.click(screen.getByTitle("Visual editor"));
    expect(await screen.findByText("Fixed")).toBeTruthy();
    await user.click(screen.getByTitle("Visual editor"));
  });

  it("switches to the source with what a component's Markdown prop holds", async () => {
    const { root } = await openPanel(
      defineConfig({
        name: "Test Site",
        repo: { owner: "o", name: "r", branch: "main" },
        components: { Callout: { props: { text: fields.markdown() } } },
        collections: {
          docs: collection({
            label: "Docs",
            path: "src/content/docs/*.mdx",
            schema: { title: fields.text() },
            body: { components: ["Callout"] },
          }),
        },
      }),
      {
        url: "/collections/docs/one",
        files: {
          "src/content/docs/one.mdx":
            '---\ntitle: One\n---\n\n<Callout text="Hi" />\n',
        },
      },
    );
    const block = (
      await screen.findByText("Callout", { selector: ".v-block__name" })
    ).closest(".v-block") as HTMLElement;
    // Its settings start open.
    await within(block).findByText("Hi");
    const { editor } = block.querySelector(".ProseMirror") as HTMLElement & {
      editor: Editor;
    };
    act(() => {
      editor.commands.insertContentAt(
        editor.state.doc.content.size - 1,
        " there",
      );
    });
    // Before the prop's editor has reported it, the body's own toolbar
    // coming first.
    fireEvent.click(screen.getAllByTitle("Edit MDX source")[0]);
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Code").value).toContain(
      "Hi there",
    );
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await screen.findByText("Saved to disk");
    expect(
      await readFile(path.join(root, "src/content/docs/one.mdx"), "utf8"),
    ).toContain("Hi there");
  });

  it("takes in a new value from outside", async () => {
    const ed = open("Before\n");
    await screen.findByText("Before");
    ed.view.rerender(
      <RichTextEditor value={"After\n"} onChange={ed.onChange} env={env} />,
    );
    expect(await screen.findByText("After")).toBeTruthy();
    // A value that does not parse is left alone.
    ed.view.rerender(
      <RichTextEditor value="<Broken" onChange={ed.onChange} env={env} />,
    );
    expect(screen.getByText("After")).toBeTruthy();
  });

  it("leaves out what plain Markdown cannot hold", async () => {
    open("Hello\n", { format: "md" });
    await screen.findByText("Hello");
    expect(screen.queryByRole("button", { name: "Underline" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Insert/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Styles/ })).toBeNull();
    expect((tool("Image") as HTMLButtonElement).disabled).toBe(true);
  });

  it("edits an image's alt text and title", async () => {
    const user = userEvent.setup();
    const ed = open('Before ![Old](/a.png "Tip") after\n');
    await screen.findByText(/Before/);
    expect(tool("Image").classList.contains("is-active")).toBe(false);

    // Double-clicking the image opens its details.
    fireEvent.doubleClick(document.querySelector(".ProseMirror img")!);
    let dialog = within(screen.getByRole("dialog", { name: "Image details" }));
    expect(
      screen.getByRole("dialog").querySelector("img")!.getAttribute("src"),
    ).toBe("/a.png");
    const alt = dialog.getByLabelText<HTMLTextAreaElement>("Alt text");
    expect(alt.value).toBe("Old");
    expect(dialog.getByLabelText<HTMLInputElement>("Title").value).toBe("Tip");
    // Alt text is one line; an empty title is dropped.
    fireEvent.change(alt, { target: { value: "  Luther's\n [rose]  " } });
    await user.clear(dialog.getByLabelText("Title"));
    await user.click(dialog.getByRole("button", { name: "Apply" }));
    await ed.reports("Before ![Luther's \\[rose\\]](/a.png) after\n");

    // The image stays selected, and the toolbar opens its details too.
    expect(tool("Image details").classList.contains("is-active")).toBe(true);
    await user.click(tool("Image details"));
    dialog = within(screen.getByRole("dialog", { name: "Image details" }));
    expect(dialog.getByLabelText<HTMLTextAreaElement>("Alt text").value).toBe(
      "Luther's [rose]",
    );
    await user.type(dialog.getByLabelText("Title"), "Seal");
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Enter applies.
    await user.click(tool("Image details"));
    dialog = within(screen.getByRole("dialog", { name: "Image details" }));
    await user.type(dialog.getByLabelText("Title"), "Seal{Enter}");
    await ed.reports('![Luther\'s \\[rose\\]](/a.png "Seal")');
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("edits the details of an image inside a component", async () => {
    const user = userEvent.setup();
    const ed = open("<Note>\n  See ![Old](/a.png)\n</Note>\n");
    await waitFor(() =>
      expect(document.querySelector(".v-block img")).not.toBeNull(),
    );
    fireEvent.doubleClick(document.querySelector(".v-block img")!);
    const dialog = within(
      screen.getByRole("dialog", { name: "Image details" }),
    );
    await user.type(dialog.getByLabelText("Alt text"), " rose{Enter}");
    await ed.reports("![Old rose](/a.png)");
  });

  it("closes only the innermost dialog on Escape", async () => {
    const user = userEvent.setup();
    const outer = vi.fn();
    function Nested() {
      const [inner, setInner] = useState(true);
      return (
        <Modal title="Outer" onClose={outer}>
          {inner && (
            <Modal title="Inner" onClose={() => setInner(false)}>
              Inside
            </Modal>
          )}
        </Modal>
      );
    }
    render(<Nested />);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(outer).toHaveBeenCalledOnce();
  });

  it("edits image details in plain Markdown, but not when read-only", async () => {
    const user = userEvent.setup();
    // No image directory: images can't be inserted, but can be described.
    const ed = open("![](a.png)\n", { format: "md" });
    await waitFor(() =>
      expect(document.querySelector(".ProseMirror img")).not.toBeNull(),
    );
    act(() => void ed.editor().commands.setNodeSelection(1));
    await user.click(tool("Image details"));
    await user.type(screen.getByLabelText("Alt text"), "A{Enter}");
    await ed.reports("![A](a.png)\n");
    ed.view.unmount();

    open("![](a.png)\n", { readOnly: true });
    await waitFor(() =>
      expect(document.querySelector(".ProseMirror img")).not.toBeNull(),
    );
    fireEvent.doubleClick(document.querySelector(".ProseMirror img")!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("inserts images in an entry's body", async () => {
    const user = userEvent.setup();
    const config = defineConfig({
      name: "Test Site",
      repo: { owner: "o", name: "r", branch: "main" },
      assets: { images: { label: "Images", directory: "public/images" } },
      components: {
        Hero: {
          props: { image: fields.image({ directory: "public/images" }) },
        },
      },
      collections: {
        pages: collection({
          label: "Pages",
          path: "src/content/pages/*.mdx",
          body: {
            images: { directory: "public/images" },
            components: ["Hero"],
          },
          schema: { title: fields.text() },
        }),
      },
    });
    const { root } = await openPanel(config, {
      url: "/collections/pages/home",
      files: {
        "src/content/pages/home.mdx":
          '---\ntitle: Home\n---\n\n<Hero image="/images/a.png" />\n',
        "public/images/a.png": "a",
      },
    });
    const hero = (
      await screen.findByText("Hero", { selector: ".v-block__name" })
    ).closest(".v-block") as HTMLElement;
    expect(hero.querySelector("img.v-thumb")?.getAttribute("src")).toContain(
      "a.png",
    );

    /** Picks a.png from the asset picker; the image's dialog opens next. */
    const insert = async () => {
      await user.click(tool("Image"));
      const picker = await screen.findByRole("dialog");
      expect(within(picker).getByText("Insert image")).toBeTruthy();
      await user.dblClick(
        await within(picker).findByRole("button", { name: /a\.png/ }),
      );
      return within(
        await screen.findByRole("dialog", { name: "Describe the image" }),
      );
    };

    // A new image asks for its alt text.
    const details = await insert();
    expect(
      screen.getByRole("dialog").querySelector("img")!.getAttribute("src"),
    ).toContain("a.png");
    // The description box keeps the focus, a frame on too, so typing
    // describes the image rather than replacing it.
    await act(() => new Promise((r) => requestAnimationFrame(r)));
    expect(document.activeElement).toBe(details.getByLabelText("Alt text"));
    await user.keyboard("A sunrise");
    await user.click(details.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The cursor is left after the new image, so writing goes on after it.
    const editor = (
      document.querySelector(".ProseMirror") as HTMLElement & {
        editor: Editor;
      }
    ).editor;
    expect(tool("Image").classList.contains("is-active")).toBe(false);
    expect(editor.state.selection.$from.nodeBefore?.attrs.alt).toBe(
      "A sunrise",
    );
    // Skipping leaves the next one without any.
    await user.click((await insert()).getByRole("button", { name: "Skip" }));
    expect(
      document.querySelectorAll(".ProseMirror img[data-src]"),
    ).toHaveLength(2);

    await waitFor(() =>
      expect(screen.getByText("Unsaved changes")).toBeTruthy(),
    );
    await user.click(screen.getByRole("button", { name: /^Save/ }));
    await screen.findByText("Saved to disk");
    const saved = await readFile(
      path.join(root, "src/content/pages/home.mdx"),
      "utf8",
    );
    expect(saved).toContain("![A sunrise](/images/a.png)");
    expect(saved).toContain("![](/images/a.png)");
  });
});

describe("component image props", () => {
  /** A page whose `Shot` component keeps its image as `storeAs` says. */
  function shotConfig(storeAs: "filename" | "relative" | "public" | "repo") {
    const directory =
      storeAs === "public" ? "public/shots" : "src/assets/shots";
    return defineConfig({
      name: "Test Site",
      repo: { owner: "o", name: "r", branch: "main" },
      assets: { shots: { label: "Shots", directory } },
      components: {
        Shot: {
          props: {
            src: fields.image({ directory, storeAs }),
            caption: fields.text(),
          },
        },
      },
      collections: {
        docs: collection({
          label: "Docs",
          path: "src/content/docs/*.mdx",
          body: { components: ["Shot"] },
          schema: { title: fields.text() },
        }),
      },
    });
  }

  const cases = [
    {
      storeAs: "filename",
      before: "a.png",
      after: "b.png",
      dir: "src/assets/shots",
    },
    {
      storeAs: "relative",
      before: "../../assets/shots/a.png",
      after: "../../assets/shots/b.png",
      dir: "src/assets/shots",
    },
    {
      storeAs: "public",
      before: "/shots/a.png",
      after: "/shots/b.png",
      dir: "public/shots",
    },
    {
      storeAs: "repo",
      before: "src/assets/shots/a.png",
      after: "src/assets/shots/b.png",
      dir: "src/assets/shots",
    },
  ] as const;

  it.each(cases)(
    "previews and saves a $storeAs image",
    async ({ storeAs, before, after, dir }) => {
      const user = userEvent.setup();
      const file = "src/content/docs/intro.mdx";
      const { root } = await openPanel(shotConfig(storeAs), {
        url: "/collections/docs/intro",
        files: {
          [file]: `---\ntitle: Intro\n---\n\n<Shot src="${before}" caption="One" />\n\nText\n`,
          [`${dir}/a.png`]: "a",
          [`${dir}/b.png`]: "b",
        },
      });
      const block = (
        await screen.findByText("Shot", { selector: ".v-block__name" })
      ).closest(".v-block") as HTMLElement;
      const repoUrl = (name: string) => encodeURIComponent(`${dir}/${name}`);

      // The header thumbnail and the settings' preview load the file.
      expect(block.querySelector("img.v-thumb")?.getAttribute("src")).toContain(
        repoUrl("a.png"),
      );
      const preview = () =>
        block.querySelector(".v-image-field__preview img")?.getAttribute("src");
      expect(preview()).toContain(repoUrl("a.png"));
      expect(within(block).getByText("a.png")).toBeTruthy();

      // A new choice previews, and is saved in the field's own form.
      await user.click(within(block).getByRole("button", { name: "Replace" }));
      const dialog = await screen.findByRole("dialog");
      await user.dblClick(
        await within(dialog).findByRole("button", { name: /b\.png/ }),
      );
      await waitFor(() => expect(preview()).toContain(repoUrl("b.png")));
      expect(block.querySelector("img.v-thumb")?.getAttribute("src")).toContain(
        repoUrl("b.png"),
      );
      await waitFor(() =>
        expect(screen.getByText("Unsaved changes")).toBeTruthy(),
      );
      await user.click(screen.getByRole("button", { name: /^Save/ }));
      await screen.findByText("Saved to disk");
      expect(await readFile(path.join(root, file), "utf8")).toContain(
        `<Shot src="${after}" caption="One" />`,
      );
    },
  );

  it("converts images in lists, and keeps expressions and other props", async () => {
    const user = userEvent.setup();
    const config = defineConfig({
      name: "Test Site",
      repo: { owner: "o", name: "r", branch: "main" },
      components: {
        Row: {
          props: {
            photos: fields.array(
              fields.object({
                image: fields.image({
                  directory: "src/assets/shots",
                  storeAs: "filename",
                }),
                title: fields.text(),
              }),
            ),
            background: fields.image({ directory: "src/assets/shots" }),
            caption: fields.text(),
          },
        },
      },
      collections: {
        docs: collection({
          label: "Docs",
          path: "src/content/docs/*.mdx",
          body: { components: ["Row"] },
          schema: { title: fields.text() },
        }),
      },
    });
    const file = "src/content/docs/intro.mdx";
    const { root } = await openPanel(config, {
      url: "/collections/docs/intro",
      files: {
        [file]:
          '---\ntitle: Intro\n---\n\n<Row photos={[{ image: "a.png", title: "A" }]} background={bg} caption="One" />\n',
        "src/assets/shots/a.png": "a",
      },
    });
    const block = (
      await screen.findByText("Row", { selector: ".v-block__name" })
    ).closest(".v-block") as HTMLElement;
    await user.click(within(block).getByTitle("Edit settings"));
    await user.type(within(block).getByLabelText("Caption"), "!");
    await waitFor(() =>
      expect(screen.getByText("Unsaved changes")).toBeTruthy(),
    );
    await user.click(screen.getByRole("button", { name: /^Save/ }));
    await screen.findByText("Saved to disk");
    const saved = await readFile(path.join(root, file), "utf8");
    expect(saved).toContain('image: "a.png"');
    expect(saved).toContain("background={bg}");
    expect(saved).toContain('caption="One!"');
  });

  it("writes back the images nobody changed as the file had them", async () => {
    const user = userEvent.setup();
    const config = defineConfig({
      name: "Test Site",
      repo: { owner: "o", name: "r", branch: "main" },
      components: {
        Shot: {
          props: {
            src: fields.image({ directory: "public/shots" }),
            caption: fields.text(),
          },
        },
      },
      collections: {
        docs: collection({
          label: "Docs",
          path: "src/content/docs/*.mdx",
          body: { components: ["Shot"] },
          schema: { title: fields.text() },
        }),
      },
    });
    const file = "src/content/docs/intro.mdx";
    const { root } = await openPanel(config, {
      url: "/collections/docs/intro",
      files: {
        // A URL outside the field's directory, which reads as one in it.
        [file]:
          '---\ntitle: Intro\n---\n\n<Shot src="/images/elsewhere.png" caption="One" />\n',
      },
    });
    const block = (
      await screen.findByText("Shot", { selector: ".v-block__name" })
    ).closest(".v-block") as HTMLElement;
    await user.type(within(block).getByLabelText("Caption"), "!");
    await waitFor(() =>
      expect(screen.getByText("Unsaved changes")).toBeTruthy(),
    );
    await user.click(screen.getByRole("button", { name: /^Save/ }));
    await screen.findByText("Saved to disk");
    expect(await readFile(path.join(root, file), "utf8")).toContain(
      '<Shot src="/images/elsewhere.png" caption="One!" />',
    );
  });

  it("previews images in components inside a Markdown field", async () => {
    const config = defineConfig({
      name: "Test Site",
      repo: { owner: "o", name: "r", branch: "main" },
      components: {
        Shot: {
          props: { src: fields.image({ directory: "src/assets/shots" }) },
        },
      },
      collections: {
        docs: collection({
          label: "Docs",
          path: "src/content/docs/*.mdx",
          body: false,
          schema: { intro: fields.markdown({ components: ["Shot"] }) },
        }),
      },
    });
    await openPanel(config, {
      url: "/collections/docs/intro",
      files: {
        "src/content/docs/intro.mdx":
          '---\nintro: <Shot src="../../assets/shots/a.png" />\n---\n',
        "src/assets/shots/a.png": "a",
      },
    });
    const block = (
      await screen.findByText("Shot", { selector: ".v-block__name" })
    ).closest(".v-block") as HTMLElement;
    expect(block.querySelector("img.v-thumb")?.getAttribute("src")).toContain(
      encodeURIComponent("src/assets/shots/a.png"),
    );
  });

  it("moves relative image references with an entry moved to another folder", async () => {
    const config = defineConfig({
      name: "Test Site",
      repo: { owner: "o", name: "r", branch: "main" },
      components: {
        Shot: {
          props: {
            src: fields.image({ directory: "src/assets/shots" }),
            caption: fields.text(),
          },
        },
      },
      collections: {
        docs: collection({
          label: "Docs",
          path: "src/content/docs/**.mdx",
          body: {
            images: { directory: "src/assets/shots" },
            components: ["Shot"],
          },
          schema: { title: fields.text() },
        }),
      },
    });
    const { root } = await openPanel(config, {
      url: "/collections/docs/guides/intro",
      files: {
        "src/content/docs/guides/intro.mdx":
          '---\ntitle: Intro\n---\n\n![A](../../../assets/shots/a.png)\n\n<Shot src="../../../assets/shots/a.png" caption="One" />\n\nSee [the page](/elsewhere).\n',
        "src/assets/shots/a.png": "a",
      },
    });
    await screen.findByText("Shot", { selector: ".v-block__name" });
    fireEvent.change(screen.getByPlaceholderText("auto"), {
      target: { value: "intro" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await screen.findByText("Saved to disk");
    const saved = await readFile(
      path.join(root, "src/content/docs/intro.mdx"),
      "utf8",
    );
    expect(saved).toContain("![A](../../assets/shots/a.png)");
    expect(saved).toContain(
      '<Shot src="../../assets/shots/a.png" caption="One" />',
    );
    expect(saved).toContain("See [the page](/elsewhere).");
    // The editor it moves to previews them.
    await waitFor(() =>
      expect(window.location.pathname).toBe("/admin/collections/docs/intro"),
    );
    const thumb = await waitFor(() => {
      const img = document.querySelector("img.v-thumb");
      expect(img).not.toBeNull();
      return img!;
    });
    expect(thumb.getAttribute("src")).toContain(
      encodeURIComponent("src/assets/shots/a.png"),
    );
  });

  it("moves a Markdown field's image props once with an entry moved to another folder", async () => {
    const config = defineConfig({
      name: "Test Site",
      repo: { owner: "o", name: "r", branch: "main" },
      components: {
        Shot: {
          props: { src: fields.image({ directory: "src/assets/shots" }) },
        },
      },
      collections: {
        docs: collection({
          label: "Docs",
          path: "src/content/docs/**.mdx",
          body: false,
          schema: {
            title: fields.text(),
            intro: fields.markdown({ components: ["Shot"] }),
          },
        }),
      },
    });
    const { root } = await openPanel(config, {
      url: "/collections/docs/guides/intro",
      files: {
        "src/content/docs/guides/intro.mdx":
          '---\ntitle: Intro\nintro: <Shot src="../../../assets/shots/a.png" />\n---\n',
        "src/assets/shots/a.png": "a",
      },
    });
    await screen.findByText("Shot", { selector: ".v-block__name" });
    fireEvent.change(screen.getByPlaceholderText("auto"), {
      target: { value: "intro" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await screen.findByText("Saved to disk");
    expect(
      await readFile(path.join(root, "src/content/docs/intro.mdx"), "utf8"),
    ).toContain('<Shot src="../../assets/shots/a.png" />');
    await waitFor(() =>
      expect(window.location.pathname).toBe("/admin/collections/docs/intro"),
    );
    // The editor it moves to holds the saved data, not data moved again.
    // The old editor's thumbnail can still be showing for a moment (the
    // saved path resolved against the old folder), so wait for it to settle.
    await waitFor(() =>
      expect(
        document.querySelector("img.v-thumb")?.getAttribute("src"),
      ).toContain(encodeURIComponent("src/assets/shots/a.png")),
    );
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });
});
