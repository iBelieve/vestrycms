/**
 * Property tests for the path, slug and frontmatter helpers: each pair of
 * functions that writes and reads the same thing must agree.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fields } from "../src/config/index.js";
import { parseEntry, serializeEntry } from "../src/core/entries.js";
import {
  dateFromSlug,
  entryPath,
  isSafeRepoPath,
  isSafeSlug,
  parsePathPattern,
  relativePath,
  resolveRelative,
  safeFileName,
  slugFromPath,
  slugify,
  slugWithDate,
  slugWithoutDate,
} from "../src/core/paths.js";
import {
  assetToRepoPath,
  assetsToRepoPaths,
  assetsToStored,
  compareSortValues,
  defaultStorage,
  repoPathToAsset,
  rewriteReferences,
} from "../src/core/values.js";

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS) || 200 });

const segment = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,6}$/);
const dirArb = fc.array(segment, { maxLength: 3 }).map((s) => s.join("/"));
const fileArb = fc
  .array(segment, { minLength: 1, maxLength: 4 })
  .map((s) => s.join("/"));

const dateArb = fc
  .date({
    min: new Date("1900-01-01T00:00:00Z"),
    max: new Date("2100-12-31T00:00:00Z"),
    noInvalidDate: true,
  })
  .map((d) => d.toISOString().slice(0, 10));

describe("paths", () => {
  it("resolves a relative path back to the file", () => {
    fc.assert(
      fc.property(dirArb, fileArb, (dir, file) => {
        expect(resolveRelative(dir, relativePath(dir, file))).toBe(file);
      }),
    );
  });

  it("reads the slug back from an entry's path", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "src/content/posts/*.md",
          "posts/**/index.mdx",
          "data/*.json",
        ),
        fc.array(segment, { minLength: 1, maxLength: 3 }),
        (pattern, parts) => {
          const parsed = parsePathPattern(pattern);
          const slug = parsed.deep ? parts.join("/") : parts[0];
          // Segments never start with `_`, which Astro ignores.
          fc.pre(isSafeSlug(slug));
          expect(slugFromPath(parsed, entryPath(parsed, slug))).toBe(slug);
        },
      ),
    );
  });
});

describe("slugs", () => {
  it("slugifies to a safe slug, and only once", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 30 }), (input) => {
        const slug = slugify(input);
        expect(slugify(slug)).toBe(slug);
        expect(slug === "" || isSafeSlug(slug)).toBe(true);
      }),
    );
  });

  it("puts a date in a slug's file name and reads it back", () => {
    fc.assert(
      fc.property(dirArb, segment, dateArb, (dir, name, date) => {
        const slug = dir ? `${dir}/${name}` : name;
        const dated = slugWithDate(slug, date);
        expect(dateFromSlug(dated)).toBe(date);
        expect(slugWithoutDate(dated)).toBe(slugWithoutDate(slug));
        expect(slugWithDate(dated, date)).toBe(dated);
      }),
    );
  });
});

describe("assets", () => {
  it.each(["relative", "public", "repo"] as const)(
    "reads back a %s reference to a file in the field's directory",
    (storeAs) => {
      fc.assert(
        fc.property(
          fc.constantFrom(
            "public/images",
            "src/assets/images",
            "src/content/posts",
          ),
          fileArb,
          fc.constantFrom(
            "src/content/posts/a.md",
            "src/content/b/c/d.mdx",
            "e.md",
          ),
          (directory, name, entryFile) => {
            fc.pre(storeAs !== "public" || directory.startsWith("public/"));
            const field = { directory, storeAs };
            const repoPath = `${directory}/${name}`;
            const stored = repoPathToAsset(field, repoPath, entryFile);
            expect(assetToRepoPath(field, stored, entryFile)).toBe(repoPath);
          },
        ),
      );
    },
  );
});

describe("public URLs", () => {
  it("reads a URL as the public file it names, in any field's directory", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("public/images", "public/shots", "src/assets/images"),
        fileArb.filter((f) => !/^(src|public)\//.test(f)),
        (directory, path) => {
          const url = `/${path}`;
          const repoPath = assetToRepoPath({ directory }, url, "src/a.md");
          expect(repoPath).toBe(`public/${path}`);
          expect(
            repoPathToAsset({ directory, storeAs: "public" }, repoPath, ""),
          ).toBe(url);
        },
      ),
    );
  });

  it("reads a repository path written with a leading slash", () => {
    const field = { directory: "src/assets/images" };
    expect(assetToRepoPath(field, "/src/assets/images/a.png", "x.md")).toBe(
      "src/assets/images/a.png",
    );
    expect(
      assetToRepoPath({ directory: "public/shots" }, "/public/shots/a.png", ""),
    ).toBe("public/shots/a.png");
  });

  it("writes a file outside a filename field's directory so it still names it", () => {
    const field = {
      directory: "src/assets/images",
      storeAs: "filename" as const,
    };
    for (const value of ["/images/a.png", "src/assets/other/b.png"]) {
      const repoPath = assetToRepoPath(field, value, "src/content/x.md");
      expect(repoPathToAsset(field, repoPath, "src/content/x.md")).toBe(value);
    }
    expect(
      repoPathToAsset(field, "src/assets/images/c.png", "src/content/x.md"),
    ).toBe("c.png");
    // In a folder of the directory, as the site joins it to the directory.
    expect(
      repoPathToAsset(field, "src/assets/images/sub/d.png", "src/content/x.md"),
    ).toBe("sub/d.png");
  });

  it("writes a file outside public/ as a relative path, not a URL", () => {
    const field = { directory: "public/images" };
    const file = "src/content/posts/b.md";
    const stored = repoPathToAsset(field, "src/content/posts/x.png", file);
    expect(stored).toBe("./x.png");
    expect(assetToRepoPath(field, stored, file)).toBe(
      "src/content/posts/x.png",
    );
    expect(
      repoPathToAsset(
        { directory: "public/images", storeAs: "repo" },
        "assets/z.png",
        "src/content/c.md",
      ),
    ).toBe("../../assets/z.png");
  });

  it("keeps a protocol-relative URL", () => {
    const field = { directory: "public/shots" };
    const url = "//cdn.example.com/a.png";
    expect(assetToRepoPath(field, url, "")).toBe(url);
    expect(repoPathToAsset(field, url, "")).toBe(url);
  });

  it("stores URLs by default in public/ itself", () => {
    const field = { directory: "public" };
    expect(defaultStorage(field)).toBe("public");
    expect(assetToRepoPath(field, "/src/a.pdf", "")).toBe("public/src/a.pdf");
    expect(repoPathToAsset(field, "public/a.pdf", "src/content/x.md")).toBe(
      "/a.pdf",
    );
  });
});

describe("frontmatter", () => {
  /** Values a YAML 1.1 reader might mistake for another type, and filler. */
  const scalarString = fc.oneof(
    fc.string({ maxLength: 12 }),
    fc.constantFrom(
      "2026-11-13",
      "yes",
      "No",
      "~",
      "null",
      "0123",
      "1:30",
      ".inf",
      "1e3",
      "0x1F",
      "- a",
      "a: b",
      "#tag",
      "'quoted'",
      "@handle",
      "",
      " lead",
      "trail ",
      "Wait---",
      "---",
      "a\n---\nb",
    ),
  );
  const value = fc.letrec((tie) => ({
    v: fc.oneof(
      { depthSize: "small" },
      scalarString,
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.array(tie("v"), { maxLength: 3 }),
      fc.dictionary(fc.constantFrom("a", "b", "title"), tie("v"), {
        maxKeys: 2,
      }),
    ),
  })).v;

  /** A body, perhaps with rules (`---`) where frontmatter would close. */
  const bodyArb = fc
    .array(
      fc.constantFrom(
        "Body text",
        "---",
        "***",
        "",
        "  ---",
        "a---",
        "----",
        "--- # doc",
        "+++",
      ),
      { maxLength: 5 },
    )
    .map((lines) => lines.join("\n").trim())
    .map((body) => (body ? `${body}\n` : ""));

  it.each(["md", "yaml", "json"] as const)(
    "reads back what a %s entry writes",
    (format) => {
      fc.assert(
        fc.property(
          fc.dictionary(
            fc.constantFrom("title", "date", "tags", "on", "n"),
            value,
          ),
          bodyArb,
          (data, written) => {
            const body = format === "md" ? written : "";
            const text = serializeEntry(format, { data, body });
            expect(parseEntry(format, text)).toEqual({ data, body });
          },
        ),
      );
    },
  );

  it("gives a body Astro would read as frontmatter an empty one", () => {
    // Astro ends frontmatter at any line that starts with `---` or `+++`.
    for (const body of [
      "---\n\n```yaml\n--- # doc\n```\n",
      "---\n\nA\n\n----\n",
      "---\n\n+++\n",
    ]) {
      const text = serializeEntry("md", { data: {}, body });
      expect(text).toBe(`---\n---\n\n${body}`);
      expect(parseEntry("md", text)).toEqual({ data: {}, body });
    }
    expect(serializeEntry("md", { data: {}, body: "---\n\nA\n" })).toBe(
      "---\n\nA\n",
    );
  });
});

describe("uploaded file names", () => {
  const nameArb = fc.oneof(
    fc.string({ unit: "grapheme", maxLength: 16 }),
    fc
      .array(fc.constantFrom(..."aZ9 ._-/\\é()ü", ".", ".."), { maxLength: 8 })
      .map((cs) => cs.join("")),
  );

  it("stores any name as a safe, lower-case file name, and only once", () => {
    fc.assert(
      fc.property(nameArb, (name) => {
        const safe = safeFileName(name);
        expect(safe).toMatch(/^[a-z0-9._-]+$/);
        expect(isSafeRepoPath(`public/files/${safe}`)).toBe(true);
        expect(safeFileName(safe)).toBe(safe);
      }),
    );
  });
});

describe("sort order", () => {
  const sortValue = fc.oneof(
    fc.integer({ min: -3, max: 3 }),
    fc.double({ noNaN: true, min: -3, max: 3 }),
    fc.constantFrom("", "a", "B", "10", "9", "123a", "2026-11-13"),
    fc.boolean(),
    fc.constant(null),
    fc.constant(undefined),
    fc.constantFrom(
      new Date("2026-11-13T00:00:00Z"),
      new Date("2025-01-01T00:00:00Z"),
    ),
    fc.constantFrom([], [""], ["a"], [null, ""]),
  );

  it.each([1, -1])("is a total order (direction %i)", (dir) => {
    fc.assert(
      fc.property(sortValue, sortValue, sortValue, (a, b, c) => {
        const cmp = (x: unknown, y: unknown) =>
          Math.sign(compareSortValues(x, y, dir));
        expect(cmp(a, a)).toBe(0);
        expect(cmp(a, b)).toBe(-cmp(b, a) || 0);
        // Transitive: a ≤ b ≤ c means a ≤ c.
        expect(cmp(a, b) <= 0 && cmp(b, c) <= 0 && cmp(a, c) > 0).toBe(false);
      }),
    );
  });
});

describe("asset references on save", () => {
  const entryFile = fc.constantFrom(
    "src/content/posts/a.md",
    "src/content/posts/2026/b.mdx",
    "src/content/c.md",
  );
  /** References as a file may hold them, in any of the forms read. */
  const storedArb = fc.oneof(
    fc.constantFrom(
      "./x.png",
      "../images/y.png",
      "../../assets/images/z.png",
      "/images/x.png",
      "/src/assets/images/x.png",
      "src/assets/images/x.png",
      "public/images/x.png",
      "x.png",
      "sub/x.png",
      "https://example.org/x.png",
      "//cdn.example.org/x.png",
    ),
    fileArb,
  );
  const fieldArb = fc.record({
    directory: fc.constantFrom("public/images", "src/assets/images"),
    storeAs: fc.constantFrom(
      undefined,
      "relative" as const,
      "public" as const,
      "repo" as const,
      "filename" as const,
    ),
  });

  it("writes back a reference nobody changed as the file had it", () => {
    fc.assert(
      fc.property(
        fieldArb,
        fc.array(storedArb, { minLength: 1, maxLength: 3 }),
        entryFile,
        (field, values, file) => {
          const schema = {
            image: fields.image(field),
            gallery: fields.array(fields.image(field)),
          };
          const data = { image: values[0], gallery: values };
          const written = new Map<string, string>();
          const editor = assetsToRepoPaths(schema, data, file, written);
          // A file named in two ways is written back in one of them.
          fc.pre(new Set(editor.gallery as string[]).size === values.length);
          expect(assetsToStored(schema, editor, file, written)).toEqual(data);
        },
      ),
    );
  });

  it("still names the same file when the entry moves", () => {
    fc.assert(
      fc.property(
        fieldArb,
        storedArb,
        entryFile,
        entryFile,
        (field, value, from, to) => {
          const schema = { image: fields.image(field) };
          const written = new Map<string, string>();
          const editor = assetsToRepoPaths(
            schema,
            { image: value },
            from,
            written,
          );
          const moved = assetsToStored(schema, editor, to, written);
          expect(assetsToRepoPaths(schema, moved, to).image).toBe(editor.image);
        },
      ),
    );
  });
});

describe("renamed references", () => {
  const id = fc.constantFrom("a", "b", "c", "news/d");
  const schema = {
    author: fields.reference({ collection: "people" }),
    other: fields.reference({ collection: "places" }),
    editors: fields.array(fields.reference({ collection: "people" })),
    meta: fields.object({ by: fields.reference({ collection: "people" }) }),
  };
  const dataArb = fc.record(
    {
      author: id,
      other: id,
      editors: fc.array(id, { maxLength: 3 }),
      meta: fc.record({ by: id }),
    },
    { requiredKeys: [] },
  );

  it("follows a rename, and a rename back restores the data", () => {
    fc.assert(
      fc.property(dataArb, id, (data, from) => {
        const to = "renamed";
        const renamed = rewriteReferences(schema, data, "people", from, to);
        const text = JSON.stringify(data);
        const refersTo = (d: typeof data, slug: string) =>
          [d.author, d.editors, d.meta?.by].flat().includes(slug as never);
        expect(renamed !== null).toBe(refersTo(data, from));
        if (!renamed) return;
        expect(refersTo(renamed as typeof data, from)).toBe(false);
        expect(renamed.other).toBe(data.other);
        expect(rewriteReferences(schema, renamed, "people", to, from)).toEqual(
          data,
        );
        expect(JSON.stringify(data)).toBe(text);
      }),
    );
  });
});
