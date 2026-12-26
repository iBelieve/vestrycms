import type { IncomingMessage, ServerResponse } from "node:http";
import { expect, it, vi } from "vitest";
import type { VestryConfig } from "../src/config/types.js";
import { validateConfig } from "../src/config/validate.js";
import { createApi } from "../src/core/api.js";
import {
  DEV_USER_HEADER,
  type PageHandlers,
} from "../src/core/custom-pages.js";
import type { PublicUser } from "../src/core/roles.js";
import { isPageReact, pageModules } from "../src/integration/custom-pages.js";
import { withDevUser } from "../src/integration/dev-middleware.js";

const page = { label: "Orders", component: "src/admin/orders/page.tsx" };
const config: VestryConfig = {
  repo: { owner: "o", name: "r" },
  customPages: {
    orders: { ...page, api: "src/admin/orders/api.ts" },
    drafts: { ...page, api: "src/admin/drafts/api.ts", role: "editor" },
  },
};
const user = (role: PublicUser["role"]): PublicUser => ({
  id: "1",
  email: "ann@example.org",
  name: "Ann “A”",
  role,
  status: "active",
  origin: "invite",
  createdAt: "",
});
const header = (u: PublicUser) => encodeURIComponent(JSON.stringify(u));

/** The API behind the dev server's middleware, asked by `as`. */
async function ask(path: string, as: PublicUser | null, devProxy = true) {
  const handler = vi.fn(() => ({ ok: true }));
  const load = () => Promise.resolve({ default: handler });
  const pageHandlers: PageHandlers = { orders: load, drafts: load };
  const api = createApi({
    config,
    index: { builtAt: "", files: {} },
    basePath: "/admin",
    env: () => undefined,
    pageHandlers,
    devProxy,
  });
  const headers = as ? { [DEV_USER_HEADER]: header(as) } : undefined;
  const response = await api.handle(
    new Request(`http://localhost/admin/api/pages/${path}`, { headers }),
  );
  return { status: response.status, handler };
}

it("hands a page's requests to the site only from those who may open it", async () => {
  const admin = await ask("orders/list/12", user("admin"));
  expect(admin.status).toBe(200);
  expect(admin.handler).toHaveBeenCalledWith(
    expect.objectContaining({ path: ["list", "12"], user: user("admin") }),
  );
  for (const [path, as, status] of [
    ["orders/list", user("editor"), 403],
    ["orders/list", null, 401],
    ["nothing/list", user("admin"), 404],
    ["toString", user("admin"), 404],
  ] as const) {
    const refused = await ask(path, as);
    expect(refused.status).toBe(status);
    expect(refused.handler).not.toHaveBeenCalled();
  }
  expect((await ask("drafts/list", user("editor"))).status).toBe(200);
});

it("doesn't believe the dev header in production", async () => {
  const { status, handler } = await ask("orders/list", user("admin"), false);
  expect(status).toBe(401);
  expect(handler).not.toHaveBeenCalled();
});

it("replaces a dev header the browser sent", async () => {
  const request = (): IncomingMessage =>
    ({
      url: "/admin/api/pages/orders",
      headers: { host: "localhost", [DEV_USER_HEADER]: "forged" },
      rawHeaders: ["Host", "localhost", "X-Vestry-Dev-User", "forged"],
    }) as unknown as IncomingMessage;
  const res = {} as ServerResponse;
  const signedOut = request();
  await withDevUser(async () => null)(signedOut, res, () => {});
  expect(signedOut.headers[DEV_USER_HEADER]).toBeUndefined();
  expect(signedOut.rawHeaders).toEqual(["Host", "localhost"]);

  const signedIn = request();
  await withDevUser(async () => user("admin"))(signedIn, res, () => {});
  expect(signedIn.rawHeaders.slice(2)).toEqual([
    DEV_USER_HEADER,
    header(user("admin")),
  ]);
});

it("loads each page's modules, and gives its component the panel's React", () => {
  expect(pageModules("/site", config, "api")).toContain(
    `"orders": () => import("/site/src/admin/orders/api.ts")`,
  );
  const react = (id: string, importer?: string) =>
    isPageReact("/site", config, id, importer);
  expect(react("react", "/site/src/admin/orders/List.tsx")).toBe(true);
  expect(react("react/jsx-runtime", "/site/src/admin/orders/a.tsx")).toBe(true);
  expect(react("react", "/site/src/other/Island.tsx")).toBe(false);
  expect(react("react-router", "/site/src/admin/orders/a.tsx")).toBe(false);
  expect(react("react")).toBe(false);
});

it("checks custom pages in the config", () => {
  const check = (name: string, change: object) => () =>
    validateConfig({
      ...config,
      customPages: { [name]: { ...page, ...change } },
    });
  expect(check("orders", {})).not.toThrow();
  expect(check("Orders", {})).toThrow(/lowercase/);
  expect(check("orders", { label: " " })).toThrow(/needs a label/);
  expect(check("orders", { component: "../page.tsx" })).toThrow(/component/);
  expect(check("orders", { api: "" })).toThrow(/api must be a path/);
  expect(check("orders", { role: "guest" })).toThrow(/role/);
  expect(check("orders", { icon: "nope" })).toThrow(/icon/);
  expect(check("orders", { badge: true })).toThrow(/badge/);
});
