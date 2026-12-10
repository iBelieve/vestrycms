/**
 * A model-based test of saving: any run of creates, edits, renames and
 * deletes, through ContentService, leaves the repository holding what a
 * plain map of entries would, with every reference following a rename.
 */
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { collection, defineConfig, fields } from "../src/config/index.js";
import { normalizePath } from "../src/core/paths.js";
import { ContentService } from "../src/core/service.js";
import {
  gitBlobSha,
  SourceError,
  toBytes,
  type ContentSource,
  type FileChange,
  type FileData,
} from "../src/core/source.js";

// A command reads and writes a handful of files in memory, and a run has at
// most twenty.
const runs = Number(process.env.FC_RUNS) || 200;
fc.configureGlobal({ numRuns: runs });
vi.setConfig({ testTimeout: Math.max(5_000, runs * 20) });

/** A repository in memory, committing each set of changes at once. */
class MemorySource implements ContentSource {
  files = new Map<string, FileData>();
  #commits = 0;
  info = () => ({ kind: "local" as const, label: "memory" });
  head = async () => `c${this.#commits}`;
  async list(directory: string) {
    const prefix = `${normalizePath(directory)}/`;
    return [...this.files]
      .filter(([p]) => p.startsWith(prefix))
      .map(([path, f]) => ({ path, sha: f.sha }));
  }
  read = async (path: string) => this.files.get(normalizePath(path)) ?? null;
  async commit(changes: FileChange[]) {
    const next = new Map(this.files);
    for (const c of changes) {
      if ("delete" in c) next.delete(c.path);
      else {
        const bytes = toBytes(c.content);
        next.set(c.path, { bytes, sha: await gitBlobSha(bytes) });
      }
    }
    this.files = next;
    return { sha: `c${++this.#commits}` };
  }
}

const config = defineConfig({
  repo: { owner: "o", name: "r" },
  collections: {
    posts: collection({
      label: "Posts",
      path: "src/content/posts/**.md",
      schema: {
        title: fields.text(),
        related: fields.reference({ collection: "posts" }),
        authors: fields.array(fields.reference({ collection: "people" })),
      },
    }),
    people: collection({
      label: "People",
      path: "src/data/people.yaml",
      schema: { id: fields.text(), name: fields.text() },
    }),
  },
});

interface Post {
  title: string;
  body: string;
  related?: string;
  authors?: string[];
}

interface Model {
  posts: Map<string, Post>;
  /** In the list's order. */
  people: Map<string, string>;
}

type Real = { service: ContentService };
type Command = fc.AsyncCommand<Model, Real>;

const postSlug = fc.constantFrom("a", "b", "news/c", "news/d");
const personId = fc.constantFrom("ann", "bo", "cy");
const titleArb = fc.constantFrom("Hello", "Wait---", "yes", "a: b", "#1", "");
const bodyArb = fc.constantFrom("", "Text.\n", "---\n\nText.\n\n---\n");

/** What the service should hand back for a post. */
function expected(post: Post) {
  return {
    title: post.title,
    ...(post.related === undefined ? {} : { related: post.related }),
    ...(post.authors === undefined ? {} : { authors: post.authors }),
  };
}

async function expectRefused(save: Promise<unknown>, code: string) {
  await expect(save).rejects.toMatchObject({ code });
  await expect(save).rejects.toBeInstanceOf(SourceError);
}

class CreatePost implements Command {
  constructor(
    readonly slug: string,
    readonly post: Post,
  ) {}
  check = () => true;
  async run(m: Model, { service }: Real) {
    const save = service.saveEntry("posts", null, {
      data: expected(this.post),
      body: this.post.body,
      slug: this.slug,
    });
    if (m.posts.has(this.slug)) return expectRefused(save, "exists");
    await save;
    // A copy: renames update the model's posts in place, and fast-check
    // runs this command again, as it was, while it shrinks a failure.
    m.posts.set(this.slug, { ...this.post });
  }
  toString = () => `createPost(${this.slug}, ${JSON.stringify(this.post)})`;
}

class EditPost implements Command {
  constructor(
    readonly slug: string,
    readonly title: string,
    readonly stale: boolean,
  ) {}
  check = (m: Readonly<Model>) => m.posts.has(this.slug);
  async run(m: Model, { service }: Real) {
    const opened = (await service.getEntry("posts", this.slug))!;
    const post = { ...m.posts.get(this.slug)!, title: this.title };
    let changed = false;
    if (this.stale) {
      // Someone else saves it first (perhaps as it was).
      const other = await service.saveEntry("posts", this.slug, {
        data: { ...opened.data, title: `${this.title}!` },
        body: opened.body,
        sha: opened.sha,
      });
      m.posts.set(this.slug, { ...post, title: `${this.title}!` });
      changed = other.sha !== opened.sha;
    }
    const save = service.saveEntry("posts", this.slug, {
      data: expected(post),
      body: post.body,
      sha: opened.sha,
    });
    if (changed) return expectRefused(save, "conflict");
    await save;
    m.posts.set(this.slug, post);
  }
  toString = () =>
    `editPost(${this.slug}, ${this.title}, stale: ${this.stale})`;
}

class RenamePost implements Command {
  constructor(
    readonly slug: string,
    readonly to: string,
  ) {}
  check = (m: Readonly<Model>) =>
    m.posts.has(this.slug) && this.slug !== this.to;
  async run(m: Model, { service }: Real) {
    const opened = (await service.getEntry("posts", this.slug))!;
    const save = service.saveEntry("posts", this.slug, {
      data: opened.data,
      body: opened.body,
      sha: opened.sha,
      slug: this.to,
    });
    if (m.posts.has(this.to)) return expectRefused(save, "exists");
    await save;
    const post = m.posts.get(this.slug)!;
    m.posts.delete(this.slug);
    m.posts.set(this.to, post);
    for (const p of m.posts.values())
      if (p.related === this.slug) p.related = this.to;
  }
  toString = () => `renamePost(${this.slug} → ${this.to})`;
}

class DeletePost implements Command {
  constructor(readonly slug: string) {}
  check = (m: Readonly<Model>) => m.posts.has(this.slug);
  async run(m: Model, { service }: Real) {
    await service.deleteEntry("posts", this.slug);
    m.posts.delete(this.slug);
  }
  toString = () => `deletePost(${this.slug})`;
}

class SavePerson implements Command {
  constructor(
    readonly id: string,
    readonly name: string,
  ) {}
  check = () => true;
  async run(m: Model, { service }: Real) {
    const exists = m.people.has(this.id);
    await service.saveEntry("people", exists ? this.id : null, {
      data: { id: this.id, name: this.name },
    });
    m.people.set(this.id, this.name);
  }
  toString = () => `savePerson(${this.id}, ${this.name})`;
}

class RenamePerson implements Command {
  constructor(
    readonly id: string,
    readonly to: string,
  ) {}
  check = (m: Readonly<Model>) => m.people.has(this.id) && this.id !== this.to;
  async run(m: Model, { service }: Real) {
    const save = service.saveEntry("people", this.id, {
      data: { id: this.to, name: m.people.get(this.id) },
    });
    if (m.people.has(this.to)) return expectRefused(save, "exists");
    await save;
    m.people = new Map(
      [...m.people].map(([id, name]) => [id === this.id ? this.to : id, name]),
    );
    for (const p of m.posts.values())
      p.authors = p.authors?.map((a) => (a === this.id ? this.to : a));
  }
  toString = () => `renamePerson(${this.id} → ${this.to})`;
}

const postArb: fc.Arbitrary<Post> = fc.record(
  {
    title: titleArb,
    body: bodyArb,
    related: postSlug,
    authors: fc.array(personId, { maxLength: 2 }),
  },
  { requiredKeys: ["title", "body"] },
);

const commands = [
  fc.tuple(postSlug, postArb).map(([s, p]) => new CreatePost(s, p)),
  fc
    .tuple(postSlug, titleArb, fc.boolean())
    .map(([s, t, stale]) => new EditPost(s, t, stale)),
  fc.tuple(postSlug, postSlug).map(([s, to]) => new RenamePost(s, to)),
  postSlug.map((s) => new DeletePost(s)),
  fc.tuple(personId, titleArb).map(([id, name]) => new SavePerson(id, name)),
  fc.tuple(personId, personId).map(([id, to]) => new RenamePerson(id, to)),
];

/** The repository's entries, read back through the service. */
async function readBack(service: ContentService) {
  const posts: Record<string, unknown> = {};
  for (const { slug } of await service.listEntries("posts")) {
    const entry = (await service.getEntry("posts", slug))!;
    posts[slug] = { data: entry.data, body: entry.body };
  }
  const people = await service.listEntries("people");
  return { posts, people: people.map((p) => [p.slug, p.data.name]) };
}

/** The entries the model holds, as `readBack` gives them. */
function modelled(m: Model) {
  const posts: Record<string, unknown> = {};
  for (const [slug, post] of m.posts)
    posts[slug] = { data: expected(post), body: post.body };
  return { posts, people: [...m.people] };
}

describe("saving entries", () => {
  it("keeps the repository in step with a model of its entries", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.commands(commands, { maxCommands: 20 }),
        async (cmds) => {
          const service = new ContentService(config, new MemorySource(), {
            builtAt: "",
            files: {},
          });
          const model: Model = { posts: new Map(), people: new Map() };
          await fc.asyncModelRun(() => ({ model, real: { service } }), cmds);
          expect(await readBack(service)).toEqual(modelled(model));
        },
      ),
    );
  });
});
