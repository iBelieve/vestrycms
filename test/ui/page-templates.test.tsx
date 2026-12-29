// @vitest-environment jsdom
/** Choosing, switching and showing entries' templates in the control panel. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { act, fireEvent, screen, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { openPanel } from "./harness.js";
import { collection, defineConfig, fields } from "../../src/config/index.js";

const config = defineConfig({
  repo: { owner: "o", name: "r", branch: "main" },
  collections: {
    pages: collection({
      label: "Pages",
      path: "src/pages/*.md",
      body: false,
      columns: ["template"],
      defaultTemplate: "standard",
      schema: { title: fields.text() },
      templates: {
        home: {
          slugs: ["index"],
          description: "The front page.",
          schema: { hero: fields.text({ required: true }) },
        },
        standard: {
          label: "Standard page",
          schema: { lead: fields.text() },
        },
        landing: { schema: { offer: fields.text({ required: true }) } },
      },
    }),
  },
});
const files = {
  "src/pages/index.md": "---\ntitle: Home\nhero: Hi\n---\n",
  "src/pages/about.md": "---\nlead: Hello\ntitle: About\n---\n",
  "src/pages/zest.md": "---\ntitle: Zest\ntemplate: landing\noffer: Now\n---\n",
};
const open = (url: string) => openPanel(config, { url, files });
const picker = () => screen.getByLabelText<HTMLSelectElement>("Template");
const save = () => screen.getByRole("button", { name: /Save|Create/ });
const read = (root: string, file: string) =>
  readFile(path.join(root, file), "utf8");

describe("page templates", () => {
  it("shows a fixed page its own fields and no choice", async () => {
    await open("/collections/pages/index");
    expect(await screen.findByLabelText(/Hero/)).toBeTruthy();
    expect(picker().tagName).toBe("INPUT");
    expect(picker().value).toBe("Home");
    expect(screen.getByText("The front page.")).toBeTruthy();
    expect(screen.queryByLabelText(/Lead/)).toBeNull();
  });

  it("switches templates, says what saving removes, and switches back", async () => {
    const { root } = await open("/collections/pages/about");
    expect(await screen.findByLabelText(/Lead/)).toBeTruthy();
    expect([...picker().options].map((o) => o.text)).toEqual([
      "Standard page",
      "Landing",
    ]);
    fireEvent.change(picker(), { target: { value: "landing" } });
    expect(screen.queryByLabelText(/Lead/)).toBeNull();
    expect(screen.getByText(/Saving leaves out/).textContent).toContain("Lead");

    fireEvent.change(picker(), { target: { value: "standard" } });
    expect(screen.queryByText(/Saving leaves out/)).toBeNull();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(screen.getByDisplayValue("Hello")).toBeTruthy();

    const user = userEvent.setup();
    fireEvent.change(picker(), { target: { value: "landing" } });
    await user.click(save());
    await screen.findAllByText("Offer is required");
    await user.type(screen.getByLabelText(/Offer/), "Free");
    await user.click(save());
    await screen.findByText("Saved to disk");
    expect(await read(root, "src/pages/about.md")).toBe(
      "---\ntitle: About\ntemplate: landing\noffer: Free\n---\n",
    );
    expect(screen.queryByText(/Saving leaves out/)).toBeNull();
  });

  it("creates an entry with the template chosen for it", async () => {
    const user = userEvent.setup();
    const { root } = await open("/collections/pages/new");
    await user.type(await screen.findByPlaceholderText("Title…"), "Sale");
    fireEvent.change(picker(), { target: { value: "landing" } });
    await user.type(screen.getByLabelText(/Offer/), "Half off");
    await user.click(save());
    await screen.findByText("Saved to disk");
    expect(await read(root, "src/pages/sale.md")).toBe(
      "---\ntemplate: landing\ntitle: Sale\noffer: Half off\n---\n",
    );
  });

  it("lists and sorts entries by template", async () => {
    await open("/collections/pages");
    const row = (name: string) =>
      screen.getByRole("link", { name }).closest("tr")!;
    await screen.findByRole("link", { name: "About" });
    expect(within(row("Home")).getAllByText("Home")).toHaveLength(2);
    expect(within(row("About")).getByText("Standard page")).toBeTruthy();
    const order = () =>
      ["About", "Zest"].sort((a, b) => row(a).rowIndex - row(b).rowIndex);
    // Landing, then Standard page; reversed by a second click.
    fireEvent.click(screen.getByRole("button", { name: /Template/ }));
    expect(order()).toEqual(["Zest", "About"]);
    fireEvent.click(screen.getByRole("button", { name: /Template/ }));
    expect(order()).toEqual(["About", "Zest"]);
  });

  it("says when saving would remove the body", async () => {
    const posts = defineConfig({
      repo: { owner: "o", name: "r", branch: "main" },
      collections: {
        posts: collection({
          label: "Posts",
          path: "src/posts/*.md",
          schema: { title: fields.text() },
          defaultTemplate: "standard",
          templates: { standard: {}, landing: { body: false } },
        }),
      },
    });
    await openPanel(posts, {
      url: "/collections/posts/one",
      files: { "src/posts/one.md": "---\ntitle: One\n---\n\nLong text.\n" },
    });
    await screen.findByText("Long text.");
    fireEvent.change(picker(), { target: { value: "landing" } });
    expect(screen.queryByText("Long text.")).toBeNull();
    expect(screen.getByText(/Saving leaves out/).textContent).toContain(
      "Content",
    );
    fireEvent.change(picker(), { target: { value: "standard" } });
    await screen.findByText("Long text.");
    expect(screen.queryByText("Unsaved changes")).toBeNull();

    // What was typed just before the switch comes back too.
    const { editor } = document.querySelector<HTMLElement & { editor: Editor }>(
      ".ProseMirror",
    )!;
    act(() => void editor.commands.insertContentAt(1, "Very "));
    fireEvent.blur(editor.view.dom);
    fireEvent.change(picker(), { target: { value: "landing" } });
    fireEvent.change(picker(), { target: { value: "standard" } });
    await screen.findByText("Very Long text.");
  });
});
