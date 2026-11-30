/**
 * Saves that race each other through one GitHub source, as concurrent
 * requests in a Worker isolate do. A save's conflict check and its commit
 * must see the same head: when another save lands between them, the commit
 * is made again on the new head, where the check sees the other change.
 */
import { createServer } from "node:http";
import { afterAll, expect, it } from "vitest";
import { collection, defineConfig, fields } from "../src/config/index.js";
import { MemoryCache } from "../src/core/cache.js";
import { ContentService } from "../src/core/service.js";
import { base64Decode, toText } from "../src/core/source.js";
import { GitHubSource } from "../src/core/sources/github.js";

type TreeItem = { path: string; sha: string | null };
const blobs = new Map<string, Uint8Array>();
const trees = new Map<string, TreeItem[]>();
const commits = new Map<string, { tree: string; parents: string[] }>();
let n = 0;
const sha = (p: string) =>
  `${p}${(++n).toString(16).padStart(40 - p.length, "0")}`;
const encode = (s: string) => new TextEncoder().encode(s);

/** The files the branch starts with, by path. */
function seed(files: Record<string, string>) {
  const tree = sha("t");
  trees.set(
    tree,
    Object.entries(files).map(([path, text]) => {
      const blob = sha("b");
      blobs.set(blob, encode(text));
      return { path, sha: blob };
    }),
  );
  const commit = sha("c");
  commits.set(commit, { tree, parents: [] });
  return commit;
}
let head = seed({
  "src/content/posts/x.md": "---\ntitle: X\n---\n",
  "src/content/posts/y.md": "---\ntitle: Y\n---\n",
  "src/data/links.yaml": "- id: a\n  title: A\n- id: b\n  title: B\n",
});
const shaOf = (path: string, at = head) =>
  trees.get(commits.get(at)!.tree)!.find((e) => e.path === path)!.sha!;
const fileAt = (path: string, at = head) => toText(blobs.get(shaOf(path, at))!);

/** Holds the next GET of a blob until released, and says when it arrives. */
let gate: { blob: string; arrived: () => void; held: Promise<void> } | null =
  null;
function holdBlob(blob: string) {
  let arrived!: () => void;
  let release!: () => void;
  const seen = new Promise<void>((r) => (arrived = r));
  const held = new Promise<void>((r) => (release = r));
  gate = { blob, arrived, held };
  return { seen, release };
}

let refused = 0;
let patches = 0;
/** Refuse every ref update, as a protected branch does. */
let protectedBranch = false;
// oxlint-disable-next-line typescript/no-misused-promises -- a failure here fails the test.
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length
    ? JSON.parse(Buffer.concat(chunks).toString())
    : null;
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const p = new URL(req.url!, "http://x").pathname.replace("/repos/o/r", "");
  if (req.method === "GET" && p === "/git/ref/heads/main")
    return json(200, { object: { sha: head } });
  if (req.method === "GET" && p.startsWith("/git/commits/"))
    return json(200, { tree: { sha: commits.get(p.slice(13))!.tree } });
  if (req.method === "GET" && p.startsWith("/git/trees/")) {
    const id = p.slice(11);
    const tree = trees.get(id) ?? trees.get(commits.get(id)!.tree)!;
    return json(200, {
      sha: id,
      truncated: false,
      tree: tree.map((e) => ({ ...e, type: "blob" })),
    });
  }
  if (req.method === "GET" && p.startsWith("/git/blobs/")) {
    const id = p.slice(11);
    if (gate?.blob === id) {
      const { arrived, held } = gate;
      gate = null;
      arrived();
      await held;
    }
    res.writeHead(200, { "content-type": "application/vnd.github.raw" });
    return res.end(Buffer.from(blobs.get(id)!));
  }
  if (req.method === "POST" && p === "/git/blobs") {
    const s = sha("b");
    blobs.set(s, base64Decode(body.content));
    return json(201, { sha: s });
  }
  if (req.method === "POST" && p === "/git/trees") {
    const changed = body.tree as TreeItem[];
    const next = trees
      .get(body.base_tree)!
      .filter((e) => !changed.some((t) => t.path === e.path));
    for (const t of changed)
      if (t.sha !== null) next.push({ path: t.path, sha: t.sha });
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
    patches++;
    if (protectedBranch)
      return json(422, { message: "Protected branch update failed" });
    if (commits.get(body.sha)!.parents[0] !== head) {
      refused++;
      return json(422, { message: "Update is not a fast forward" });
    }
    head = body.sha;
    return json(200, { object: { sha: head } });
  }
  json(404, { message: `unhandled ${req.method} ${p}` });
});
await new Promise<void>((r) => server.listen(0, r));
afterAll(() => void server.close());
const port = (server.address() as { port: number }).port;

const config = defineConfig({
  repo: { owner: "o", name: "r" },
  assets: { images: { label: "Images", directory: "public/images" } },
  collections: {
    posts: collection({
      label: "Posts",
      path: "src/content/posts/*.md",
      body: false,
      schema: { title: fields.text() },
    }),
    links: collection({
      label: "Links",
      path: "src/data/links.yaml",
      schema: { title: fields.text() },
    }),
  },
});

/** A service as one isolate has it: one source, one cache, nothing read yet. */
function isolate() {
  const src = new GitHubSource({
    owner: "o",
    repo: "r",
    branch: "main",
    token: "tok",
    apiBase: `http://127.0.0.1:${port}`,
    cache: new MemoryCache(),
  });
  return new ContentService(config, src, { builtAt: "", files: {} });
}

/**
 * Starts `second`, holds its read of `path` until `first` has committed,
 * then lets it go on; both outcomes are returned.
 */
async function race<A, B>(
  path: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
) {
  const hold = holdBlob(shaOf(path));
  const b = second().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  // A `second` that ends before its read would otherwise leave this waiting
  // until the test times out.
  const early = await Promise.race([hold.seen.then(() => undefined), b]);
  if (early) {
    gate = null;
    throw new Error(`The second change ended before it read ${path}`, {
      cause: "error" in early ? early.error : early.value,
    });
  }
  const a = await first();
  hold.release();
  return { a, b: await b };
}

it("refuses a save over a version saved while it was checked", async () => {
  const service = isolate();
  const opened = shaOf("src/content/posts/x.md");
  const { b } = await race(
    "src/content/posts/x.md",
    () =>
      service.saveEntry("posts", "x", { data: { title: "By A" }, sha: opened }),
    () =>
      service.saveEntry("posts", "x", { data: { title: "By B" }, sha: opened }),
  );
  // The check made again on the new head, not the refusal itself, which is
  // a 409 conflict too.
  expect(b).toMatchObject({
    error: {
      status: 409,
      code: "conflict",
      message: "This entry changed since you opened it.",
    },
  });
  expect(fileAt("src/content/posts/x.md")).toContain("title: By A");
});

it("saves both when two saves touch different files", async () => {
  const service = isolate();
  const before = refused;
  const { b } = await race(
    "src/content/posts/y.md",
    () =>
      service.saveEntry("posts", "x", {
        data: { title: "X again" },
        sha: shaOf("src/content/posts/x.md"),
      }),
    () =>
      service.saveEntry("posts", "y", {
        data: { title: "Y again" },
        sha: shaOf("src/content/posts/y.md"),
      }),
  );
  expect(b).toHaveProperty("value");
  // The second commit was refused once, then made again on the first.
  expect(refused).toBe(before + 1);
  expect(fileAt("src/content/posts/x.md")).toContain("title: X again");
  expect(fileAt("src/content/posts/y.md")).toContain("title: Y again");
});

it("keeps an edit to one list entry when another is deleted meanwhile", async () => {
  const service = isolate();
  const { b } = await race(
    "src/data/links.yaml",
    () =>
      service.saveEntry("links", "a", {
        data: { id: "a", title: "A edited" },
        sha: shaOf("src/data/links.yaml"),
      }),
    () => service.deleteEntry("links", "b"),
  );
  expect(b).toHaveProperty("value");
  const list = fileAt("src/data/links.yaml");
  expect(list).toContain("A edited");
  expect(list).not.toContain("id: b");
});

it("uploads again on the new head when its cached head was stale", async () => {
  const stale = isolate();
  await stale.listEntries("posts"); // caches the head
  await isolate().saveEntry("posts", "x", {
    data: { title: "Elsewhere" },
    sha: shaOf("src/content/posts/x.md"),
  });
  const before = refused;
  const { paths } = await stale.uploadAssets("images", "", [
    { name: "a.png", base64: "iVBORw0KGgo=" },
  ]);
  expect(refused).toBe(before + 1);
  expect(paths).toEqual(["public/images/a.png"]);
  expect(fileAt("src/content/posts/x.md")).toContain("title: Elsewhere");
  expect(shaOf("public/images/a.png")).toBeTruthy();
});

it("gives GitHub's refusal at once when the branch did not move", async () => {
  protectedBranch = true;
  const before = patches;
  try {
    await expect(
      isolate().saveEntry("posts", "x", {
        data: { title: "Refused" },
        sha: shaOf("src/content/posts/x.md"),
      }),
    ).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining("Protected branch update failed"),
    });
    expect(patches).toBe(before + 1);
  } finally {
    protectedBranch = false;
  }
});
