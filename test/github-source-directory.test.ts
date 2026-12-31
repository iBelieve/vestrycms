/**
 * GitHubSource for a site in a folder of its repository (a monorepo): it
 * reads only the folder's tree, by `<commit>:<folder>`, and its paths are
 * relative to the folder both ways.
 */
import { createServer } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import { MemoryCache } from "../src/core/cache.js";
import { base64Decode, toText } from "../src/core/source.js";
import { GitHubSource } from "../src/core/sources/github.js";

type Entry = { path: string; sha: string | null; type: string; mode: string };
const blobs = new Map<string, Uint8Array>();
const trees = new Map<string, Entry[]>();
const commits = new Map<string, { tree: string; parents: string[] }>();
let n = 0;
const sha = (p: string) =>
  `${p}${(++n).toString(16).padStart(40 - p.length, "0")}`;

const blob = (text: string) => {
  const s = sha("b");
  blobs.set(s, new TextEncoder().encode(text));
  return { sha: s, type: "blob", mode: "100644" };
};
const rootTree = sha("aa");
trees.set(rootTree, [
  { path: "package.json", ...blob("{}") },
  { path: "sites/blog/src/content/posts/a.md", ...blob("# Blog A\n") },
  { path: "sites/blog/README.md", ...blob("blog") },
  { path: "sites/shop/src/content/posts/a.md", ...blob("# Shop A\n") },
]);
let head = sha("cc");
commits.set(head, { tree: rootTree, parents: [] });
const requested: string[] = [];

// oxlint-disable-next-line typescript/no-misused-promises -- a failure here fails the test.
const server = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://x");
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length
    ? JSON.parse(Buffer.concat(chunks).toString())
    : null;
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const p = decodeURIComponent(url.pathname.replace("/repos/o/r", ""));
  requested.push(`${req.method} ${p}`);
  if (req.method === "GET" && p === "/git/ref/heads/main")
    return json(200, { object: { sha: head } });
  if (req.method === "GET" && p.startsWith("/git/commits/")) {
    const commit = commits.get(p.slice(13));
    if (!commit) return json(404, { message: "Not Found" });
    return json(200, { tree: { sha: commit.tree } });
  }
  if (req.method === "GET" && p.startsWith("/git/trees/")) {
    // `<commit>:<folder>` is the folder's tree, its paths relative to it.
    const [id, folder] = p.slice(11).split(":");
    const all = trees.get(commits.get(id)?.tree ?? id) ?? [];
    const tree = folder
      ? all
          .filter((e) => e.path.startsWith(`${folder}/`))
          .map((e) => ({ ...e, path: e.path.slice(folder.length + 1) }))
      : all;
    if (folder && !tree.length) return json(404, { message: "Not Found" });
    return json(200, { sha: id, truncated: false, tree });
  }
  if (req.method === "GET" && p.startsWith("/git/blobs/")) {
    res.writeHead(200, { "content-type": "application/vnd.github.raw" });
    return res.end(Buffer.from(blobs.get(p.slice(11))!));
  }
  if (req.method === "POST" && p === "/git/blobs") {
    const s = sha("b");
    blobs.set(s, base64Decode(body.content));
    return json(201, { sha: s });
  }
  if (req.method === "POST" && p === "/git/trees") {
    const changed = new Set(body.tree.map((t: Entry) => t.path));
    const next = trees.get(body.base_tree)!.filter((e) => !changed.has(e.path));
    for (const t of body.tree) if (t.sha !== null) next.push(t);
    const s = sha("t");
    trees.set(s, next);
    return json(201, { sha: s });
  }
  if (req.method === "POST" && p === "/git/commits") {
    const s = sha("c");
    commits.set(s, body);
    return json(201, { sha: s, html_url: `http://x/commit/${s}` });
  }
  if (req.method === "PATCH" && p === "/git/refs/heads/main") {
    if (commits.get(body.sha)!.parents[0] !== head)
      return json(422, { message: "Update is not a fast forward" });
    head = body.sha;
    return json(200, { object: { sha: head } });
  }
  json(404, { message: `unhandled ${req.method} ${p}` });
});
await new Promise<void>((r) => server.listen(0, r));
afterAll(() => void server.close());
const port = (server.address() as { port: number }).port;

/** Someone else's push, straight to the fake repository. */
function push(path: string, text: string) {
  const tree = sha("t");
  trees.set(tree, [
    ...trees.get(commits.get(head)!.tree)!.filter((e) => e.path !== path),
    { path, ...blob(text) },
  ]);
  const commit = sha("c");
  commits.set(commit, { tree, parents: [head] });
  head = commit;
}

const cache = new MemoryCache();
const source = (directory?: string) =>
  new GitHubSource({
    owner: "o",
    repo: "r",
    branch: "main",
    directory,
    token: "tok",
    apiBase: `http://127.0.0.1:${port}`,
    cache,
  });

describe("GitHubSource in a folder of the repository", () => {
  const blog = source("/sites/blog/");
  const shop = source("sites/shop");

  it("lists and reads the folder's files by their paths in it", async () => {
    expect((await blog.list("")).map((e) => e.path).sort()).toEqual([
      "README.md",
      "src/content/posts/a.md",
    ]);
    expect(await blog.list("src/content/posts")).toHaveLength(1);
    expect(toText((await blog.read("src/content/posts/a.md"))!.bytes)).toBe(
      "# Blog A\n",
    );
    expect(await blog.read("package.json")).toBeNull();
    // Reads only the folder's tree, never the whole repository's.
    expect(requested).toContain(`GET /git/trees/${head}:sites/blog`);
    expect(requested).not.toContain(`GET /git/trees/${head}`);
  });

  it("keeps each folder's files apart in a shared cache", async () => {
    expect(toText((await shop.read("src/content/posts/a.md"))!.bytes)).toBe(
      "# Shop A\n",
    );
    expect((await source().list("")).map((e) => e.path).sort()).toContain(
      "package.json",
    );
  });

  it("commits into the folder, leaving the rest of the repository as it was", async () => {
    await blog.commit(
      [
        { path: "src/content/posts/b.md", content: "# Blog B\n" },
        { path: "README.md", delete: true },
      ],
      { message: "Add B" },
    );
    const root = trees.get(commits.get(head)!.tree)!.map((e) => e.path);
    expect(root.sort()).toEqual([
      "package.json",
      "sites/blog/src/content/posts/a.md",
      "sites/blog/src/content/posts/b.md",
      "sites/shop/src/content/posts/a.md",
    ]);
    expect((await blog.list("")).map((e) => e.path).sort()).toEqual([
      "src/content/posts/a.md",
      "src/content/posts/b.md",
    ]);
    expect(toText((await blog.read("src/content/posts/b.md"))!.bytes)).toBe(
      "# Blog B\n",
    );
  });

  it("has no files while its folder is not in the repository yet", async () => {
    const fresh = source("sites/new");
    expect(await fresh.list("")).toEqual([]);
    expect(await fresh.read("src/content/posts/a.md")).toBeNull();
    await fresh.commit([{ path: "index.md", content: "# New\n" }], {
      message: "Start",
    });
    expect((await fresh.list("")).map((e) => e.path)).toEqual(["index.md"]);
  });

  it("saves on top of another project's push, which left its files alone", async () => {
    await blog.head();
    push("sites/shop/src/content/posts/a.md", "# Shop A, again\n");
    const other = head;
    // The blog's cached head is from before the push.
    const { sha: saved } = await blog.commit(
      [{ path: "src/content/posts/a.md", content: "# Blog A, again\n" }],
      { message: "Edit A" },
    );
    expect(head).toBe(saved);
    expect(commits.get(saved)!.parents).toEqual([other]);
    const root = trees.get(commits.get(saved)!.tree)!;
    const text = (p: string) =>
      toText(blobs.get(root.find((e) => e.path === p)!.sha!)!);
    expect(text("sites/shop/src/content/posts/a.md")).toBe("# Shop A, again\n");
    expect(text("sites/blog/src/content/posts/a.md")).toBe("# Blog A, again\n");
  });

  it("reports a conflict when the push changed a file it saves", async () => {
    await blog.head();
    push("sites/blog/src/content/posts/a.md", "# Someone else's A\n");
    const other = head;
    await expect(
      blog.commit([{ path: "src/content/posts/a.md", content: "# Mine\n" }], {
        message: "Edit A",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(head).toBe(other);
  });

  it("reports a conflict for a save that deletes a file, whatever the push changed", async () => {
    await blog.head();
    push("sites/shop/src/content/posts/b.md", "# Links to blog B\n");
    await expect(
      blog.commit(
        [
          { path: "src/content/posts/b.md", delete: true },
          { path: "src/content/posts/c.md", content: "# Blog C\n" },
        ],
        { message: "Rename B to C" },
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("reports a conflict for a save that asks not to be moved onto a push", async () => {
    await blog.head();
    push("sites/shop/src/content/posts/d.md", "# Elsewhere\n");
    await expect(
      blog.commit(
        [{ path: "src/content/posts/a.md", content: "# Renamed\n" }],
        {
          message: "Rename in list",
          rebase: false,
        },
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("says which folder it edits, and links to it", () => {
    expect(blog.info()).toEqual({
      kind: "github",
      label: "o/r/sites/blog@main",
      branch: "main",
      url: "https://github.com/o/r/tree/main/sites/blog",
    });
  });

  it("doesn't take a commit GitHub can't find for a missing folder", async () => {
    const saved = head;
    // The branch names a commit that GitHub doesn't have yet.
    head = sha("cc");
    try {
      const lost = new GitHubSource({
        owner: "o",
        repo: "r",
        branch: "main",
        directory: "sites/blog",
        token: "tok",
        apiBase: `http://127.0.0.1:${port}`,
        cache: new MemoryCache(),
      });
      await expect(lost.list("")).rejects.toMatchObject({ status: 404 });
      await expect(lost.read("src/content/posts/a.md")).rejects.toMatchObject({
        status: 404,
      });
      // Nor one it only knows from the cache, as our own commits are.
      const cached = new MemoryCache();
      await cached.set(`gh:o/r:commit:${head}`, rootTree);
      const known = new GitHubSource({
        owner: "o",
        repo: "r",
        branch: "main",
        directory: "sites/blog",
        token: "tok",
        apiBase: `http://127.0.0.1:${port}`,
        cache: cached,
      });
      await expect(known.list("")).rejects.toMatchObject({ status: 404 });
    } finally {
      head = saved;
    }
  });
});
