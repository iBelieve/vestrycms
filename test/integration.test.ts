/**
 * The Astro integration's Node side: its hooks and virtual modules, the dev
 * server bridge, the build-time index and the formatter and logo modules.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import vestry, { collection, defineConfig, fields } from "../src/index.js";
import { buildIndex } from "../src/integration/build-index.js";
import { nodeToFetchHandler } from "../src/integration/dev-middleware.js";
import {
  detectFormatter,
  formatSetup,
  formatterModule,
} from "../src/integration/formatter.js";
import {
  findGitRoot,
  foldersUpTo,
  withRepoDirectory,
} from "../src/integration/git.js";
import { logoModule } from "../src/integration/logo.js";

const config = defineConfig({
  name: "Test Site",
  repo: { owner: "o", name: "r", branch: "main" },
  collections: {
    posts: collection({
      label: "Posts",
      path: "src/content/posts/**.md",
      schema: { title: fields.text(), tags: fields.array(fields.text()) },
    }),
    links: collection({
      label: "Links",
      path: "src/data/links.yaml",
      schema: { title: fields.text() },
    }),
  },
});

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "vestry-integration-"));
  const posts = path.join(root, "src/content/posts");
  await mkdir(path.join(posts, "2026"), { recursive: true });
  await writeFile(
    path.join(posts, "first.md"),
    "---\ntitle: First\ntags:\n  - a\n---\n\n# Hello\n\nSome *text* <b>here</b>.\n",
  );
  await writeFile(
    path.join(posts, "2026/second.md"),
    "---\ntitle: Second\n---\n",
  );
  await writeFile(path.join(posts, "notes.txt"), "not an entry");
  await writeFile(path.join(posts, "broken.md"), "---\ntitle: [\n---\n");
  // A Prettier without the browser build the control panel needs.
  await mkdir(path.join(root, "node_modules/prettier"), { recursive: true });
  await writeFile(
    path.join(root, "node_modules/prettier/package.json"),
    '{ "name": "prettier", "main": "index.js" }',
  );
});

afterAll(() => rm(root, { recursive: true, force: true }));

/** Run a request through a Node server that uses `handler`. */
async function serve(
  handler: (
    req: IncomingMessage,
    res: ServerResponse,
    next: (err?: unknown) => void,
  ) => unknown,
  request: (base: string) => Promise<Response>,
): Promise<{ response: Response; nextCalls: unknown[] }> {
  const nextCalls: unknown[] = [];
  const server = createServer((req, res) =>
    handler(req, res, (err) => {
      nextCalls.push(err);
      res.statusCode = 418;
      res.end("next");
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await request(`http://127.0.0.1:${port}`);
    await response.clone().arrayBuffer();
    return { response, nextCalls };
  } finally {
    server.close();
  }
}

describe("nodeToFetchHandler", () => {
  it("passes the request through and writes the response back", async () => {
    const seen: Request[] = [];
    const handler = nodeToFetchHandler(async (request) => {
      seen.push(request);
      const headers = new Headers({ "x-reply": "yes" });
      headers.append("set-cookie", "a=1");
      headers.append("set-cookie", "b=2");
      return new Response(`got ${await request.text()}`, {
        status: 201,
        headers,
      });
    });
    const { response } = await serve(handler, (base) =>
      fetch(`${base}/admin/api/x?y=1`, {
        method: "POST",
        headers: { "x-forwarded-proto": "https", "x-test": "1" },
        body: "hello",
      }),
    );
    expect(response.status).toBe(201);
    expect(await response.text()).toBe("got hello");
    expect(response.headers.get("x-reply")).toBe("yes");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(seen[0].url).toMatch(
      /^https:\/\/127\.0\.0\.1:\d+\/admin\/api\/x\?y=1$/,
    );
    expect(seen[0].headers.get("x-test")).toBe("1");
  });

  it("sends a response without a body", async () => {
    const handler = nodeToFetchHandler(
      async () => new Response(null, { status: 304 }),
    );
    const { response } = await serve(handler, (base) => fetch(base));
    expect(response.status).toBe(304);
  });

  it("takes the origin from TLS or HTTP/2, and skips pseudo-headers", async () => {
    const seen: Request[] = [];
    const handler = nodeToFetchHandler(async (request) => {
      seen.push(request);
      return new Response(null, { status: 204 });
    });
    const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
    const next = vi.fn();
    await handler(
      {
        url: "/admin/api/config",
        method: "GET",
        headers: {
          ":method": "GET",
          ":scheme": "https",
          ":authority": "localhost:4321",
          ":path": "/admin/api/config",
          origin: "https://localhost:4321",
        },
        socket: { encrypted: true },
      } as unknown as IncomingMessage,
      res as unknown as ServerResponse,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(204);
    expect(seen[0].url).toBe("https://localhost:4321/admin/api/config");
    expect(seen[0].headers.get("origin")).toBe("https://localhost:4321");
  });

  it("hands errors to the next middleware", async () => {
    const failure = new Error("Boom");
    const handler = nodeToFetchHandler(async () => {
      throw failure;
    });
    const { nextCalls } = await serve(handler, (base) => fetch(base));
    expect(nextCalls).toEqual([failure]);
  });
});

describe("buildIndex", () => {
  it("indexes each entry file with its listing data", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const index = await buildIndex(root, config);
    expect(Object.keys(index.files).sort()).toEqual([
      "src/content/posts/2026/second.md",
      "src/content/posts/first.md",
    ]);
    expect(index.files["src/content/posts/first.md"]).toMatchObject({
      data: { title: "First" },
      excerpt: "Some text here.",
      hasBody: true,
    });
    expect(index.files["src/content/posts/2026/second.md"]).toMatchObject({
      excerpt: undefined,
      hasBody: false,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/Could not index src\/content\/posts\/broken\.md/),
    );
    warn.mockRestore();
  });

  it("finds nothing in a folder that does not exist", async () => {
    const index = await buildIndex(path.join(root, "missing"), config);
    expect(index.files).toEqual({});
  });
});

describe("formatterModule", () => {
  const noop = `export const available = false;\nexport const pathPrefix = "";\nexport const ignore = [];\nexport const siteIgnore = [];\nexport const settings = { defaults: {}, options: {}, overrides: [], editorconfig: [] };\nexport async function formatFile(text) { return text; }\n`;

  /** A project folder holding `files`. */
  async function project(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), "vestry-formatter-"));
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), text);
    }
    return dir;
  }

  /** The `settings` the module exports. */
  const settingsOf = (source: string) =>
    JSON.parse(/^export const settings = (.*);$/m.exec(source)![1]);

  it("is a no-op when turned off, or without a formatter or Prettier's browser build", async () => {
    expect(await formatterModule(process.cwd(), false)).toBe(noop);
    expect(await formatterModule(root)).toBe(noop);
    // The project lists Prettier, but its Prettier has no browser build.
    await writeFile(
      path.join(root, "package.json"),
      '{ "devDependencies": { "prettier": "^3.0.0" } }',
    );
    try {
      expect(detectFormatter(root, true)).toBe("prettier");
      expect(await formatterModule(root)).toBe(noop);
    } finally {
      await rm(path.join(root, "package.json"));
    }
  });

  it("formats with the project's Prettier, config and ignore file", async () => {
    const source = await formatterModule(process.cwd());
    expect(source).toContain("export const available = true;");
    expect(source).toMatch(/import \* as prettier from ".*standalone\.mjs";/);
    expect(source).toContain(
      `export const ignore = ${JSON.stringify([
        await import("node:fs").then((fs) =>
          fs.readFileSync(".prettierignore", "utf8"),
        ),
      ])};`,
    );
    expect(settingsOf(source)).toMatchObject({
      defaults: {},
      overrides: [],
      editorconfig: [],
    });
    expect(settingsOf(source).options).not.toHaveProperty("plugins");
  });

  it("detects Oxfmt, then Prettier, from the project's config and package.json", async () => {
    const detect = async (files: Record<string, string>, format?: boolean) => {
      const dir = await project(files);
      try {
        return detectFormatter(dir, format);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    };
    const pkg = (deps: object) => JSON.stringify({ devDependencies: deps });
    expect(await detect({})).toBeNull();
    expect(await detect({ "package.json": "not json" })).toBeNull();
    expect(await detect({ ".oxfmtrc.json": "{}" })).toBe("oxfmt");
    expect(await detect({ "oxfmt.config.ts": "" })).toBe("oxfmt");
    expect(await detect({ "package.json": pkg({ oxfmt: "1" }) })).toBe("oxfmt");
    expect(
      await detect({
        "package.json": pkg({ oxfmt: "1", prettier: "3" }),
        ".prettierrc": "{}",
      }),
    ).toBe("oxfmt");
    expect(await detect({ "package.json": pkg({ prettier: "3" }) })).toBe(
      "prettier",
    );
    expect(await detect({ ".prettierrc.json": "{}" })).toBe("prettier");
    expect(await detect({ "prettier.config.mjs": "" })).toBe("prettier");
    expect(await detect({ "package.json": '{ "prettier": {} }' })).toBe(
      "prettier",
    );
    expect(await detect({ ".oxfmtrc.json": "{}" }, false)).toBeNull();
    expect(detectFormatter(root, "oxfmt")).toBe("oxfmt");
    expect(detectFormatter(root, "prettier")).toBe("prettier");
  });

  it("formats as Oxfmt with Vestry's Prettier, its config, editorconfig and ignore patterns", async () => {
    const dir = await project({
      ".oxfmtrc.jsonc": `{
        // Comments and trailing commas, as in Oxfmt's own configs.
        "$schema": "./node_modules/oxfmt/configuration_schema.json",
        "printWidth": 90,
        "sortImports": true,
        "overrides": [{ "files": ["*.yaml"], "options": { "bracketSpacing": false, "sortPackageJson": false } }],
        "ignorePatterns": ["src/content/", "*.json",],
      }`,
      ".prettierignore": "drafts/\n",
      ".editorconfig": "root = true\n[*]\nindent_size = 4\n",
    });
    try {
      const source = await formatterModule(dir);
      const vestryPrettier = path.dirname(
        createRequire(import.meta.url).resolve("prettier/package.json"),
      );
      expect(source).toContain(
        `import * as prettier from ${JSON.stringify(path.join(vestryPrettier, "standalone.mjs"))};`,
      );
      expect(source).toContain(
        `export const ignore = ${JSON.stringify(["drafts/\n", "src/content/\n*.json"])};`,
      );
      expect(settingsOf(source)).toEqual({
        defaults: { printWidth: 100 },
        options: { printWidth: 90 },
        overrides: [{ files: ["*.yaml"], options: { bracketSpacing: false } }],
        editorconfig: [{ files: ["*"], properties: { indent_size: "4" } }],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe("in a monorepo", () => {
    let repo: string;
    let site: string;
    beforeEach(async () => {
      repo = await project({ ".git/HEAD": "ref: refs/heads/main\n" });
      site = path.join(repo, "sites/blog");
      await mkdir(site, { recursive: true });
    });
    afterEach(() => rm(repo, { recursive: true, force: true }));

    const add = async (files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(repo, name)), { recursive: true });
        await writeFile(path.join(repo, name), text);
      }
    };

    const setup = () => formatSetup(site, true);

    it("takes the nearest folder's formatter, run from the nearest folder with its config", async () => {
      expect(setup()).toBeNull();
      await add({ "package.json": '{ "devDependencies": { "oxfmt": "1" } }' });
      expect(setup()).toEqual({ formatter: "oxfmt", home: repo });
      // The site's own package, run from there until a config is found.
      await add({
        "sites/blog/package.json": '{ "devDependencies": { "oxfmt": "1" } }',
      });
      expect(setup()).toEqual({ formatter: "oxfmt", home: site });
      await add({ ".oxfmtrc.json": "{}" });
      expect(setup()).toEqual({ formatter: "oxfmt", home: repo });
      // Another formatter's config above doesn't change the site's.
      await add({ "sites/.prettierrc": "{}" });
      expect(setup()).toEqual({ formatter: "oxfmt", home: repo });
      expect(formatSetup(site, "prettier")).toEqual({
        formatter: "prettier",
        home: path.join(repo, "sites"),
      });
      await add({
        "sites/blog/package.json": '{ "devDependencies": { "prettier": "3" } }',
      });
      expect(setup()).toEqual({
        formatter: "prettier",
        home: path.join(repo, "sites"),
      });
      expect(detectFormatter(site, true)).toBe("prettier");
      expect(formatSetup(site, false)).toBeNull();
    });

    it("looks no higher than the git checkout", async () => {
      await add({ "sites/.git": "gitdir: elsewhere\n", ".oxfmtrc.json": "{}" });
      expect(findGitRoot(site)).toBe(path.join(repo, "sites"));
      expect(setup()).toBeNull();
      expect(formatSetup(site, "oxfmt")).toEqual({
        formatter: "oxfmt",
        home: site,
      });
    });

    it("keeps the site's own ignore file, by the site's paths", async () => {
      await add({
        ".oxfmtrc.json": "{}",
        "sites/blog/.prettierignore": "fixtures/\n",
      });
      const source = await formatterModule(site);
      expect(source).toContain("export const ignore = [];");
      expect(source).toContain('export const siteIgnore = ["fixtures/\\n"];');
    });

    it("matches the repository's patterns by the site's path from its root", async () => {
      await add({
        ".oxfmtrc.json":
          '{ "printWidth": 70, "ignorePatterns": ["sites/blog/drafts/"] }',
        ".prettierignore": "vendor/\n",
        ".editorconfig": "[*.md]\nindent_size = 4\n",
      });
      const source = await formatterModule(site);
      expect(source).toContain('export const pathPrefix = "sites/blog";');
      expect(source).toContain(
        `export const ignore = ${JSON.stringify(["vendor/\n", "sites/blog/drafts/"])};`,
      );
      expect(source).toContain("export const siteIgnore = [];");
      expect(settingsOf(source)).toMatchObject({
        options: { printWidth: 70 },
        editorconfig: [{ files: ["*.md"], properties: { indent_size: "4" } }],
      });
    });
  });

  it("reads an oxfmt.config.ts", async () => {
    const dir = await project({
      "oxfmt.config.ts":
        'const width: number = 70;\nexport default { printWidth: width, ignorePatterns: ["dist/"] };\n',
    });
    try {
      const source = await formatterModule(dir);
      expect(settingsOf(source).options).toEqual({ printWidth: 70 });
      expect(source).toContain('export const ignore = ["dist/"];');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("is a no-op, not an error, when the Oxfmt config can't be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = await project({ ".oxfmtrc.json": "{ printWidth: 70 }" });
    try {
      expect(await formatterModule(dir)).toBe(noop);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/Could not read the Oxfmt config/),
        expect.any(SyntaxError),
      );
    } finally {
      warn.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("logoModule", () => {
  const none = "export const onDark = null;\nexport const onLight = null;\n";
  const bundled = (name: string, file: string) =>
    `export { default as ${name} } from ${JSON.stringify(`${path.join(root, file)}?url`)};\n`;

  beforeAll(async () => {
    await mkdir(path.join(root, "src/assets"), { recursive: true });
    await writeFile(path.join(root, "src/assets/logo.svg"), "<svg/>");
    await writeFile(path.join(root, "src/assets/logo-light.svg"), "<svg/>");
  });

  it("bundles a logo file in the project as a build asset", () => {
    const source =
      bundled("onDark", "src/assets/logo.svg") +
      "export const onLight = null;\n";
    expect(logoModule(root, "src/assets/logo.svg")).toBe(source);
    expect(logoModule(root, "/src/assets/logo.svg")).toBe(source);
    expect(logoModule(root, "./src/assets/logo.svg")).toBe(source);
  });

  it("bundles each of the dark and light logos", () => {
    expect(
      logoModule(root, {
        onDark: "src/assets/logo.svg",
        onLight: "src/assets/logo-light.svg",
      }),
    ).toBe(
      bundled("onDark", "src/assets/logo.svg") +
        bundled("onLight", "src/assets/logo-light.svg"),
    );
    expect(logoModule(root, { onLight: "src/assets/logo-light.svg" })).toBe(
      "export const onDark = null;\n" +
        bundled("onLight", "src/assets/logo-light.svg"),
    );
  });

  it("leaves a missing file, an absolute URL or no logo to the API", () => {
    expect(logoModule(root, undefined)).toBe(none);
    expect(logoModule(root, "https://example.org/logo.svg")).toBe(none);
    expect(logoModule(root, "src/assets/missing.svg")).toBe(none);
    expect(
      logoModule(root, {
        onDark: "https://example.org/logo.svg",
        onLight: "src/assets/missing.svg",
      }),
    ).toBe(none);
  });

  it("bundles only a file inside the project", () => {
    // A folder would fail the site's build.
    expect(logoModule(root, "src/assets")).toBe(none);
    expect(logoModule(root, "src/assets/")).toBe(none);
    // The file exists, but outside the root the API would serve from.
    expect(
      logoModule(path.join(root, "src/content"), "../assets/logo.svg"),
    ).toBe(none);
  });
});

describe("the integration", () => {
  // The mode comes from the environment unless a test sets it.
  beforeEach(() => vi.stubEnv("VESTRY_MODE", undefined));
  afterEach(() => vi.unstubAllEnvs());

  type Hook = (context: unknown) => void;
  type Plugin = {
    resolveId(id: string): string | null;
    load(id: string): Promise<string | null> | string | null;
    configureServer: { order: string; handler(server: unknown): void };
  };

  /** Run `astro:config:setup` and return what it registered. */
  function setUp(
    command: "dev" | "build",
    options: Parameters<typeof vestry>[1] = {},
    siteConfig = config,
    projectRoot = root,
  ) {
    const integration = vestry(siteConfig, options);
    const registered = {
      plugins: [] as Plugin[],
      routes: [] as { pattern: string; entrypoint: string }[],
      watched: [] as string[],
      logs: [] as string[],
      optimizeDeps: [] as string[],
    };
    (integration.hooks["astro:config:setup"] as Hook)({
      command,
      config: { root: pathToFileURL(`${projectRoot}/`) },
      injectRoute: (route: { pattern: string; entrypoint: string }) =>
        registered.routes.push(route),
      updateConfig: (update: {
        vite: { plugins: Plugin[]; optimizeDeps: { include: string[] } };
      }) => {
        registered.plugins.push(...update.vite.plugins);
        registered.optimizeDeps.push(...update.vite.optimizeDeps.include);
      },
      addWatchFile: (file: string) => registered.watched.push(file),
      logger: {
        info: (line: string) => registered.logs.push(line),
        warn: (line: string) => registered.logs.push(`warn: ${line}`),
      },
    });
    return { ...registered, plugin: registered.plugins[0] };
  }

  it("injects the control panel's routes and watches the config file", async () => {
    await writeFile(path.join(root, "vestry.config.ts"), "");
    const { routes, watched, optimizeDeps } = setUp("build", { base: "/cms/" });
    expect(routes.map((r) => r.pattern)).toEqual([
      "/cms/api/[...path]",
      "/cms/[...path]",
    ]);
    expect(watched).toEqual([path.join(root, "vestry.config.ts")]);
    expect(optimizeDeps.every((dep) => dep.startsWith("vestrycms > "))).toBe(
      true,
    );
  });

  it("leaves the API route to the dev server's middleware in dev", () => {
    const { routes, plugin } = setUp("dev");
    expect(routes.map((r) => r.pattern)).toEqual(["/admin/[...path]"]);
    // Ahead of the Cloudflare plugin's, which may send /admin to the Worker.
    expect(plugin.configureServer.order).toBe("pre");
  });

  it("resolves only its own virtual modules", () => {
    const { plugin } = setUp("build");
    expect(plugin.resolveId("virtual:vestry/config")).toBe(
      "\0virtual:vestry/config",
    );
    expect(plugin.resolveId("virtual:other")).toBe(null);
  });

  it("serves the config, runtime, formatter, logo and index modules", async () => {
    const { plugin } = setUp("build");
    expect(await plugin.load("\0virtual:vestry/config")).toBe(
      `export default ${JSON.stringify(config)};`,
    );
    expect(await plugin.load("\0virtual:vestry/runtime")).toBe(
      `export const basePath = "/admin";\nexport const name = "Test Site";`,
    );
    expect(await plugin.load("\0virtual:vestry/formatter")).toContain(
      "export const available = false;",
    );
    expect(await plugin.load("\0virtual:vestry/logo")).toBe(
      "export const onDark = null;\nexport const onLight = null;\n",
    );
    const index = await plugin.load("\0virtual:vestry/index");
    expect(index).toContain("src/content/posts/first.md");
    expect(await plugin.load("\0virtual:vestry/unknown")).toBe(null);
    expect(await plugin.load("virtual:vestry/config")).toBe(null);
  });

  it("bundles the configured logo from the project root", async () => {
    await mkdir(path.join(root, "src/assets"), { recursive: true });
    await writeFile(path.join(root, "src/assets/logo.svg"), "<svg/>");
    const { plugin } = setUp(
      "build",
      {},
      { ...config, logo: "src/assets/logo.svg" },
    );
    expect(await plugin.load("\0virtual:vestry/logo")).toBe(
      logoModule(root, "src/assets/logo.svg"),
    );
    expect(await plugin.load("\0virtual:vestry/logo")).toContain(
      "src/assets/logo.svg?url",
    );
  });

  it("serves an empty index in dev", async () => {
    const { plugin } = setUp("dev");
    expect(await plugin.load("\0virtual:vestry/index")).toBe(
      `export default {"builtAt":"","files":{}};`,
    );
  });

  /** The dev server middleware `configureServer` adds, if any. */
  function middleware(plugin: Plugin) {
    const added: ((
      req: IncomingMessage,
      res: ServerResponse,
      next: (err?: unknown) => void,
    ) => unknown)[] = [];
    plugin.configureServer.handler({
      middlewares: { use: (fn: never) => added.push(fn) },
    });
    return added[0];
  }

  it("adds no dev server middleware to a build", () => {
    expect(middleware(setUp("build").plugin)).toBeUndefined();
  });

  it("serves the API from the project directory in dev", async () => {
    const { plugin, logs } = setUp("dev");
    const handler = middleware(plugin);
    expect(logs).toEqual([
      "Control panel at /admin (editing local files, no sign-in)",
    ]);
    const api = await serve(handler, (base) =>
      fetch(`${base}/admin/api/config`),
    );
    expect(await api.response.json()).toMatchObject({ mode: "local" });
    const other = await serve(handler, (base) => fetch(`${base}/elsewhere`));
    expect(other.nextCalls).toEqual([undefined]);
  });

  it("goes through GitHub in dev when asked to", () => {
    const { plugin, logs } = setUp("dev", { mode: "github" });
    middleware(plugin);
    expect(logs).toEqual(["Control panel at /admin (GitHub o/r)"]);
  });

  it("keeps dev users in SQLite with sign-in required", async () => {
    vi.stubEnv("VESTRY_MODE", "auth");
    const { plugin, logs } = setUp("dev");
    const handler = middleware(plugin);
    expect(logs).toEqual([
      "Control panel at /admin (editing local files, sign-in required)",
    ]);
    const { response } = await serve(handler, (base) =>
      fetch(`${base}/admin/api/config`),
    );
    expect(await response.json()).toMatchObject({ auth: true, user: null });
  });

  it("checks the config", () => {
    expect(() => vestry({ ...config, repo: { owner: "", name: "" } })).toThrow(
      /repo/,
    );
  });

  describe("for a site in a folder of its repository", () => {
    let repo: string;
    let site: string;
    beforeAll(async () => {
      repo = await mkdtemp(path.join(tmpdir(), "vestry-monorepo-"));
      await mkdir(path.join(repo, ".git"));
      await writeFile(
        path.join(repo, ".git/config"),
        '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:someone/R.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n',
      );
      site = path.join(repo, "sites", "blog");
      await mkdir(site, { recursive: true });
    });
    afterAll(() => rm(repo, { recursive: true, force: true }));

    const configModule = async (plugin: Plugin) =>
      JSON.parse(
        /^export default (.*);$/.exec(
          (await plugin.load("\0virtual:vestry/config"))!,
        )![1],
      ) as typeof config;

    it("finds the folder from the git checkout", async () => {
      const { plugin, logs } = setUp("build", {}, config, site);
      expect((await configModule(plugin)).repo).toEqual({
        ...config.repo,
        directory: "sites/blog",
      });
      expect(logs).toEqual([
        "Site folder in the repository: sites/blog (set repo.directory to change it)",
      ]);
    });

    it("goes through the folder on GitHub in dev", () => {
      const { plugin, logs } = setUp("dev", { mode: "github" }, config, site);
      middleware(plugin);
      expect(logs.at(-1)).toBe(
        "Control panel at /admin (GitHub o/r, folder sites/blog)",
      );
    });

    it("keeps the folder the config names, even the root", async () => {
      for (const directory of ["web", ""]) {
        const named = { ...config, repo: { ...config.repo, directory } };
        const { plugin, logs } = setUp("build", {}, named, site);
        expect((await configModule(plugin)).repo.directory).toBe(directory);
        expect(logs).toEqual([]);
      }
    });

    it("doesn't guess a folder in a checkout of another repository", async () => {
      const other = await mkdtemp(path.join(tmpdir(), "vestry-other-"));
      try {
        const project = path.join(other, "code", "site");
        await mkdir(path.join(other, ".git"), { recursive: true });
        await mkdir(project, { recursive: true });
        await writeFile(
          path.join(other, ".git/config"),
          '[remote "origin"]\n\turl = https://github.com/me/dotfiles\n',
        );
        const { plugin, logs } = setUp("build", {}, config, project);
        expect((await configModule(plugin)).repo.directory).toBeUndefined();
        expect(logs).toEqual([
          `warn: The git checkout at ${other} has no remote for the repository o/r, so the site is taken to be at the repository's root. Set repo.directory if it is in a folder (such as "code/site").`,
        ]);
        // A worktree's remotes are in the common git directory.
        await mkdir(path.join(other, "main/.git/worktrees/w"), {
          recursive: true,
        });
        await writeFile(
          path.join(other, "main/.git/config"),
          '[remote "upstream"]\n\turl = https://github.com/o/r.git/\n',
        );
        await writeFile(
          path.join(other, "main/.git/worktrees/w/commondir"),
          "../..\n",
        );
        await writeFile(
          path.join(other, "code/.git"),
          `gitdir: ${path.join(other, "main/.git/worktrees/w")}\n`,
        );
        expect(withRepoDirectory(config, project).repo.directory).toBe("site");
        await writeFile(path.join(other, "code/.git"), "nonsense\n");
        expect(withRepoDirectory(config, project)).toBe(config);
      } finally {
        await rm(other, { recursive: true, force: true });
      }
    });

    it("takes a site outside git, or at its root, to be the repository's root", () => {
      expect(withRepoDirectory(config, root)).toBe(config);
      expect(withRepoDirectory(config, repo)).toBe(config);
      expect(foldersUpTo(site, repo)).toEqual([
        site,
        path.join(repo, "sites"),
        repo,
      ]);
      expect(foldersUpTo(site, null)).toEqual([site]);
      expect(foldersUpTo(root, repo)).toEqual([root]);
    });
  });
});
