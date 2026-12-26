/**
 * The Vestry HTTP API. Runtime-agnostic: takes a `Request`, returns a
 * `Response`. The Astro route and the dev-server middleware both delegate here.
 */
import { logoFiles } from "../config/logo.js";
import type { VestryConfig } from "../config/types.js";
import { isAPIError } from "better-auth/api";
import {
  createVestryAuth,
  isEmailAddress,
  nameFromEmail,
  normalizeEmail,
  tablePrefixError,
  type AuthDatabase,
  type VestryAuth,
} from "./auth.js";
import {
  AnalyticsError,
  analyticsReport,
  isAnalyticsPeriod,
} from "./analytics/index.js";
import { sharedMemoryCache, type Cache } from "./cache.js";
import {
  answerPage,
  devUser,
  mayOpenPage,
  type PageHandlers,
} from "./custom-pages.js";
import { buildDashboard } from "./dashboard.js";
import {
  DEPLOY_HISTORY,
  deployStatus,
  deploysConfig,
  type DeployStatus,
} from "./deploys.js";
import type { BuildIndex } from "./index-types.js";
import { MailError, consoleMailer, resendMailer, type Mailer } from "./mail.js";
import { isRole, type PublicUser, type Role } from "./roles.js";
import { ContentService, type SaveEntryInput } from "./service.js";
import { SourceError, withAuthor, type ContentSource } from "./source.js";
import { isSqlDatabase } from "./sql.js";
import { submissionStore, type SubmissionDatabase } from "./submissions.js";
import { GitHubSource } from "./sources/github.js";
import { installationTokenProvider } from "./sources/github-app.js";
import { extname, normalizePath } from "./paths.js";

export type EnvReader = (key: string) => string | undefined;

export interface ApiOptions {
  config: VestryConfig;
  index: BuildIndex;
  /** URL path the control panel is mounted at, e.g. `/admin`. */
  basePath: string;
  env: EnvReader;
  /** Edit the project directory instead of the repository (dev). */
  localSource?: ContentSource;
  /**
   * Sign-in settings. Production resolves the database from the D1 binding,
   * the mailer from `config.mail` and the secret from `VESTRY_SECRET`; dev
   * and tests inject their own. With a local source sign-in is skipped
   * unless `required` is set.
   */
  auth?: {
    database?: AuthDatabase;
    mailer?: Mailer;
    secret?: string;
    required?: boolean;
    /** Development: no rate limiting, a fixed fallback secret. */
    dev?: boolean;
    /** Create the tables on first use (default true). */
    migrate?: boolean;
  };
  /** Name of the binding holding the D1 database for users and sessions. */
  databaseBinding?: string;
  /**
   * Where form submissions are kept, when not the sign-in database (a SQL
   * one: D1 or `node:sqlite`). For tests, whose sign-in runs on Better
   * Auth's memory adapter.
   */
  submissionsDatabase?: SubmissionDatabase;
  cache?: Cache;
  /** The custom pages' request handlers, by the page's key. */
  pageHandlers?: PageHandlers;
  /**
   * Development: this API is behind the dev server's middleware, which has
   * checked sign-in and names the user in `DEV_USER_HEADER`.
   */
  devProxy?: boolean;
  /** Fetch for outside services such as analytics (defaults to the global one). */
  fetch?: typeof fetch;
  /** Hook that lets hosts supply the remote source (defaults to GitHub via a GitHub App). */
  createSource?: () => ContentSource;
}

/** Per-request context the host passes along (Cloudflare bindings, etc.). */
export interface RequestContext {
  bindings?: Record<string, unknown>;
}

export interface ClientConfig {
  config: VestryConfig;
  basePath: string;
  mode: "local" | "github";
  /** Whether sign-in is required (false in plain local mode). */
  auth: boolean;
  source: { label: string; branch?: string; url?: string };
  user: PublicUser | null;
  /** Set when the host is missing bindings or secrets. */
  setupError?: string;
}

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  mdx: "text/markdown; charset=utf-8",
};

export const DEFAULT_DATABASE_BINDING = "VESTRY_DB";

/** Better Auth routes the panel uses; everything else under /auth is closed. */
const AUTH_ROUTES = new Set([
  "/email-otp/send-verification-otp",
  "/sign-in/email-otp",
  "/sign-out",
  "/get-session",
  "/ok",
]);
const DEV_SECRET = "vestry-development-secret-do-not-use-in-production";

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}

function error(message: string, status = 400, code = "error"): Response {
  return json({ error: { message, code } }, { status });
}

const notFound = () => error("Not found", 404, "not_found");

/**
 * The request's JSON body. Malformed JSON is the client's mistake, unlike a
 * `SyntaxError` from parsing a file in the repository, which is ours.
 */
async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch (e) {
    if (e instanceof SyntaxError)
      throw new SourceError(
        `Invalid request: ${e.message}`,
        400,
        "bad_request",
      );
    throw e;
  }
}

const LOCAL_USER: PublicUser = {
  id: "local",
  email: "",
  name: "Local development",
  role: "admin",
  status: "active",
  origin: "config",
  createdAt: "",
};

export function createApi(options: ApiOptions) {
  const { config, basePath } = options;
  const apiPrefix = `${basePath.replace(/\/$/, "")}/api`;
  const cookiePath = basePath.replace(/\/$/, "") || "/";
  const authRequired =
    !options.devProxy &&
    (!options.localSource || options.auth?.required === true);
  const databaseBinding = options.databaseBinding ?? DEFAULT_DATABASE_BINDING;
  let remoteSource: ContentSource | undefined;
  /**
   * One Better Auth instance per request origin: production has one, dev may
   * have a couple (localhost vs 127.0.0.1). Bounded because the Host header
   * is client-controlled on some hosts.
   */
  const authByOrigin = new Map<string, VestryAuth>();
  const MAX_ORIGINS = 4;

  // ----------------------------------------------------------- resolvers

  function resolveMailer(): Mailer | { error: string } {
    if (options.auth?.mailer) return options.auth.mailer;
    const mail = config.mail;
    if (!mail) {
      return {
        error:
          "config.mail is not set. Vestry needs an email provider to send sign-in codes.",
      };
    }
    if (mail.provider === "console") return consoleMailer();
    const apiKey = options.env("VESTRY_RESEND_API_KEY");
    if (!apiKey)
      return { error: "Missing environment variable: VESTRY_RESEND_API_KEY" };
    return resendMailer({ apiKey, from: mail.from });
  }

  // Wrapped, because Better Auth's database type includes `any`, which would
  // swallow the error case in a plain `AuthDatabase | { error }` union.
  function resolveDatabase(
    ctx: RequestContext,
  ): { database: AuthDatabase } | { error: string } {
    if (options.auth?.database) return { database: options.auth.database };
    const binding = ctx.bindings?.[databaseBinding];
    if (isD1Like(binding)) return { database: binding as AuthDatabase };
    return {
      error: `No ${databaseBinding} D1 binding. Add it to wrangler.jsonc so Vestry can store users and sessions.`,
    };
  }

  function resolveSecret(): string | { error: string } {
    const secret = options.auth?.secret ?? options.env("VESTRY_SECRET");
    if (secret) return secret;
    if (options.auth?.dev) return DEV_SECRET;
    return {
      error:
        "Missing environment variable: VESTRY_SECRET (a random string, e.g. `openssl rand -hex 32`).",
    };
  }

  function resolveAuth(
    url: URL,
    ctx: RequestContext,
  ): VestryAuth | { error: string } {
    const cached = authByOrigin.get(url.origin);
    if (cached) return cached;
    const resolved = resolveDatabase(ctx);
    if ("error" in resolved) return resolved;
    const mailer = resolveMailer();
    if ("error" in mailer) return mailer;
    const secret = resolveSecret();
    if (typeof secret !== "string") return secret;
    const tablePrefix = config.auth?.tablePrefix;
    const prefixError = tablePrefixError(tablePrefix);
    if (prefixError) return { error: prefixError };
    // Invitation links point at the configured site, not whatever host the
    // inviting admin happened to use (a preview or workers.dev URL).
    const siteOrigin =
      !options.auth?.dev && config.siteUrl
        ? config.siteUrl.replace(/\/$/, "")
        : url.origin;
    const created = createVestryAuth({
      database: resolved.database,
      mailer,
      secret,
      baseURL: url.origin,
      basePath: `${apiPrefix}/auth`,
      cookiePath,
      siteName: config.name ?? "Vestry",
      adminUrl: `${siteOrigin}${basePath}`,
      admins: config.auth?.admins ?? [],
      dev: options.auth?.dev,
      migrate: options.auth?.migrate,
      tablePrefix,
    });
    if (authByOrigin.size >= MAX_ORIGINS) {
      const oldest = authByOrigin.keys().next().value;
      if (oldest !== undefined) authByOrigin.delete(oldest);
    }
    authByOrigin.set(url.origin, created);
    return created;
  }

  function resolveSource(): ContentSource | { error: string } {
    if (options.localSource) return options.localSource;
    if (remoteSource) return remoteSource;
    if (options.createSource) return (remoteSource = options.createSource());
    const appId = options.env("VESTRY_GITHUB_APP_ID");
    const installationId = options.env("VESTRY_GITHUB_INSTALLATION_ID");
    const privateKey = options.env("VESTRY_GITHUB_PRIVATE_KEY");
    const missing = [
      !appId && "VESTRY_GITHUB_APP_ID",
      !installationId && "VESTRY_GITHUB_INSTALLATION_ID",
      !privateKey && "VESTRY_GITHUB_PRIVATE_KEY",
    ].filter(Boolean);
    if (missing.length) {
      return { error: `Missing environment variables: ${missing.join(", ")}` };
    }
    return (remoteSource = new GitHubSource({
      owner: config.repo.owner,
      repo: config.repo.name,
      branch: config.repo.branch,
      token: installationTokenProvider({
        appId: appId!,
        installationId: installationId!,
        privateKey: privateKey!,
      }),
      cache: options.cache,
    }));
  }

  // ---------------------------------------------------------------- handle

  async function handle(
    request: Request,
    ctx: RequestContext = {},
  ): Promise<Response> {
    // Better Auth may refresh the session while we check it; its Set-Cookie
    // headers are collected here and added to whatever response goes out.
    const cookies: string[] = [];
    const response = await dispatch(request, ctx, cookies);
    if (!cookies.length) return response;
    const out = new Response(response.body, response);
    for (const cookie of cookies) out.headers.append("Set-Cookie", cookie);
    return out;
  }

  async function dispatch(
    request: Request,
    ctx: RequestContext,
    cookies: string[],
  ): Promise<Response> {
    const route = parseRoute(request, apiPrefix);
    if (route instanceof Response) return route;
    const prefetched = prefetchSource(request, route);
    try {
      return await routeRequest(request, ctx, cookies, route);
    } catch (e) {
      return errorResponse(e);
    } finally {
      // Seen through even when the answer didn't need it (a refused
      // session, deploys off, a cached status): on a Worker a load still
      // running when the response goes out is cancelled with this request,
      // and never settles for whoever joined it, such as the installation
      // token's mint, which every later GitHub read in the isolate awaits.
      await prefetched;
    }
  }

  async function routeRequest(
    request: Request,
    ctx: RequestContext,
    cookies: string[],
    route: Route,
  ): Promise<Response> {
    const { url, segments, method } = route;
    // Everything that needs sign-in shares one setup check.
    const signIn = await signInSetup(url, ctx);

    // Better Auth owns sign-in under /auth: sending and checking codes,
    // sessions, sign-out. Only the routes the panel uses are reachable;
    // the admin plugin's endpoints stay behind Vestry's /users routes so
    // their guards (config admins, last admin) cannot be bypassed.
    if (segments[0] === "auth") return authRoute(request, segments, signIn);

    const user = await currentUser(request, signIn.vestryAuth, cookies);
    if (segments[0] === "config" && method === "GET")
      return configRoute(user, signIn.setupError);

    // The logo is shown on the sign-in page, so it is public.
    if (isLogoRequest(route)) {
      const source = resolveSource();
      if ("error" in source) return error(source.error, 500, "setup");
      return serveFile(
        new ContentService(config, source, options.index),
        route.url.searchParams.get("path")!,
        request,
      );
    }

    if (!user) {
      const { setupError } = signIn;
      return error(
        setupError ?? "Sign in required",
        401,
        setupError ? "setup" : "unauthorized",
      );
    }

    return signedInRoute(request, route, user, signIn, ctx);
  }

  /**
   * Starts the GitHub reads a signed-in request will need while its session
   * is checked: the installation token for the deploy status, and the
   * branch head as well for content. Only for requests that carry a session
   * cookie, so anonymous ones cost GitHub nothing. Settles once the loads
   * have, and never rejects: failures, a source that cannot be created
   * among them, are left for the real read, after the session check.
   */
  function prefetchSource(
    request: Request,
    { segments }: Route,
  ): Promise<void> | undefined {
    const what = prefetchFor(segments[0]);
    if (!what || (authRequired && !hasSessionCookie(request))) return;
    try {
      const source = resolveSource();
      if ("error" in source || !source.prefetch) return;
      return Promise.resolve(source.prefetch(what)).catch(() => {});
    } catch {
      return;
    }
  }

  /** Everything past sign-in: users, analytics, deploys and content. */
  async function signedInRoute(
    request: Request,
    route: Route,
    user: PublicUser,
    signIn: SignIn,
    ctx: RequestContext,
  ): Promise<Response> {
    const { url, segments, method } = route;
    if (segments[0] === "users") {
      return usersRoute(request, route, user, signIn);
    }
    if (segments[0] === "submissions")
      return submissionsRoute(route, user, ctx);
    if (segments[0] === "pages") return customPageRoute(request, route, user);

    // Analytics come from the provider, not the repository.
    if (segments[0] === "analytics" && method === "GET") return analytics(url);

    const baseSource = resolveSource();
    if ("error" in baseSource) return error(baseSource.error, 500, "setup");
    if (segments[0] === "deploys" && method === "GET")
      return json(await deploys(config, baseSource, user));
    const source = user.email
      ? withAuthor(baseSource, { name: user.name, email: user.email })
      : baseSource;
    return contentRoute(
      request,
      route,
      source,
      new ContentService(config, source, options.index),
    );
  }

  async function analytics(url: URL): Promise<Response> {
    const period = url.searchParams.get("period") ?? "7d";
    if (!isAnalyticsPeriod(period))
      return error(`Unknown period: ${period}`, 400, "bad_request");
    return json(
      await analyticsReport(config, period, {
        env: options.env,
        // Called bare: a detached `fetch` throws "Illegal invocation" in
        // some runtimes.
        fetch: (input, init) => (options.fetch ?? fetch)(input, init),
        cache: options.cache ?? sharedMemoryCache(),
      }),
    );
  }

  async function signInSetup(url: URL, ctx: RequestContext): Promise<SignIn> {
    if (!authRequired) return { vestryAuth: null };
    const resolved = resolveAuth(url, ctx);
    if ("error" in resolved)
      return { vestryAuth: null, setupError: resolved.error };
    await resolved.ensureMigrated();
    return { vestryAuth: resolved };
  }

  function authRoute(
    request: Request,
    segments: string[],
    { vestryAuth, setupError }: SignIn,
  ): Response | Promise<Response> {
    if (!authRequired)
      return error("Sign-in is not used in local mode", 400, "local_mode");
    if (!vestryAuth) return error(setupError!, 500, "setup");
    const authPath = `/${segments.slice(1).join("/")}`;
    if (!AUTH_ROUTES.has(authPath)) return notFound();
    return vestryAuth.auth.handler(request);
  }

  /** The signed-in user (refreshing their session), or the local user. */
  async function currentUser(
    request: Request,
    vestryAuth: VestryAuth | null,
    cookies: string[],
  ): Promise<PublicUser | null> {
    if (options.devProxy) return devUser(request);
    if (!vestryAuth) return authRequired ? null : LOCAL_USER;
    const { headers, response: session } = await vestryAuth.auth.api.getSession(
      { headers: request.headers, returnHeaders: true },
    );
    cookies.push(...headers.getSetCookie());
    return session ? vestryAuth.toPublicUser(session.user) : null;
  }

  function configRoute(
    user: PublicUser | null,
    setupError: string | undefined,
  ): Response {
    const source = resolveSource();
    const info = "error" in source ? null : source.info();
    const payload: ClientConfig = {
      config: user ? clientConfig(config) : publicConfig(config),
      basePath,
      mode: options.localSource ? "local" : "github",
      auth: authRequired,
      source: info
        ? { label: info.label, branch: info.branch, url: info.url }
        : {
            label: `${config.repo.owner}/${config.repo.name}`,
            branch: config.repo.branch,
            url: `https://github.com/${config.repo.owner}/${config.repo.name}`,
          },
      user,
      setupError: setupError ?? ("error" in source ? source.error : undefined),
    };
    return json(payload);
  }

  function isLogoRequest({ url, segments, method }: Route): boolean {
    if (segments[0] !== "file" || method !== "GET") return false;
    const path = normalizePath(url.searchParams.get("path") ?? "");
    return logoFiles(config.logo).some((logo) => normalizePath(logo) === path);
  }

  /**
   * A form's submissions, for admins: `/submissions/<form>` lists them
   * (`?before=<id>&at=<createdAt>` of the last one shown for the next page),
   * `/submissions/<form>/<id>` opens one (marking it read) or deletes it.
   */
  async function submissionsRoute(
    route: Route,
    user: PublicUser,
    ctx: RequestContext,
  ): Promise<Response> {
    if (user.role !== "admin")
      return error("Only admins can read form submissions.", 403, "forbidden");
    const form = route.segments[1];
    if (!form || !config.forms || !Object.hasOwn(config.forms, form))
      return notFound();
    const store = submissionStoreFor(ctx);
    if (store instanceof Response) return store;
    return route.segments.length === 2
      ? listSubmissions(store, route, form)
      : submissionRequest(store, route, form);
  }

  /** `/pages/<key>/…`: the site's own handler, for those who may open the page. */
  async function customPageRoute(
    request: Request,
    { segments }: Route,
    user: PublicUser,
  ): Promise<Response> {
    const key = segments[1] ?? "";
    const page = Object.hasOwn(config.customPages ?? {}, key)
      ? config.customPages![key]
      : undefined;
    if (!page) return notFound();
    if (!mayOpenPage(page, user))
      return error(`Only admins can open ${page.label}.`, 403, "forbidden");
    const load = options.pageHandlers?.[key];
    if (!load) return notFound();
    return answerPage(load, { request, path: segments.slice(2), user });
  }

  /** Who a request is from, for the dev server's middleware. */
  async function requestUser(request: Request): Promise<PublicUser | null> {
    const { vestryAuth } = await signInSetup(new URL(request.url), {});
    return currentUser(request, vestryAuth, []);
  }

  function submissionStoreFor(
    ctx: RequestContext,
  ): ReturnType<typeof submissionStore> | Response {
    const resolved = options.submissionsDatabase
      ? { database: options.submissionsDatabase }
      : resolveDatabase(ctx);
    if ("error" in resolved) {
      return error(
        options.localSource && !authRequired
          ? "Form submissions are kept in the site's D1 database, which local mode doesn't use. Start the dev server with VESTRY_MODE=auth to read them locally."
          : resolved.error,
        400,
        "setup",
      );
    }
    // The sign-in database may be any Better Auth accepts; submissions need
    // a SQL one.
    const { database } = resolved;
    if (!isSqlDatabase(database))
      return error(
        "Form submissions need a D1 or node:sqlite database (or the API's submissionsDatabase option).",
        500,
        "setup",
      );
    return submissionStore(database, config.auth?.tablePrefix);
  }

  async function listSubmissions(
    store: ReturnType<typeof submissionStore>,
    { url, method }: Route,
    form: string,
  ): Promise<Response> {
    if (method !== "GET") return notFound();
    // The cursor carries the last row's time, so paging on doesn't depend
    // on that row still being there.
    const id = url.searchParams.get("before");
    const createdAt = url.searchParams.get("at");
    if (!id !== !createdAt)
      return error("before and at go together", 400, "bad_request");
    const before = id && createdAt ? { id, createdAt } : undefined;
    return json(await store.list(form, { before }));
  }

  async function submissionRequest(
    store: ReturnType<typeof submissionStore>,
    { segments, method }: Route,
    form: string,
  ): Promise<Response> {
    const id = segments[2];
    if (!id || segments.length !== 3) return notFound();
    if (method === "DELETE") {
      await store.remove(form, id);
      return json({ ok: true });
    }
    if (method !== "GET") return notFound();
    const submission = await store.get(form, id);
    if (!submission) return notFound();
    if (!submission.readAt) await store.markRead(form, id);
    return json({ submission });
  }

  function usersRoute(
    request: Request,
    { segments, method }: Route,
    user: PublicUser,
    { vestryAuth, setupError }: SignIn,
  ): Promise<Response> | Response {
    if (!vestryAuth) {
      return error(
        setupError ?? "User management is not available in local mode",
        400,
        setupError ? "setup" : "local_mode",
      );
    }
    if (user.role !== "admin")
      return error("Only admins can manage users.", 403, "forbidden");
    const admin = userAdmin(vestryAuth, request.headers, user);
    const id = segments[1];
    if (segments.length === 1 && method === "GET") return listUsers(admin);
    if (segments.length === 1 && method === "POST")
      return inviteUser(admin, request);
    if (id && segments.length === 2 && method === "PATCH")
      return updateUser(admin, request, id);
    if (id && segments.length === 2 && method === "DELETE")
      return removeUser(admin, id);
    if (id && segments[2] === "invite" && method === "POST")
      return resendInvite(admin, id);
    return notFound();
  }

  return { handle, apiPrefix, currentUser: requestUser };
}

/** An API request: its URL, its path below the API and its method. */
interface Route {
  url: URL;
  segments: string[];
  method: string;
}

/** Whether sign-in is set up, and if not, why. */
interface SignIn {
  vestryAuth: VestryAuth | null;
  setupError?: string;
}

/** What a section of the API reads from the source first, if anything. */
function prefetchFor(section: string | undefined): "head" | "token" | null {
  switch (section) {
    case "deploys":
      return "token";
    case "status":
    case "dashboard":
    case "collections":
    case "singletons":
    case "assets":
    case "file":
      return "head";
    default:
      return null;
  }
}

/** Whether a request carries Better Auth's session cookie (`vestry.session_token`). */
function hasSessionCookie(request: Request): boolean {
  return /(?:^|;\s*)(?:__Secure-)?vestry\.session_token=/.test(
    request.headers.get("cookie") ?? "",
  );
}

/** The route of a request, or the response that refuses it. */
function parseRoute(request: Request, apiPrefix: string): Route | Response {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(apiPrefix)) return notFound();
  const rel = url.pathname.slice(apiPrefix.length);
  let segments: string[];
  try {
    segments = rel.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return error("Malformed path", 400, "bad_request");
  }
  const method = request.method.toUpperCase();
  // Cross-site writes are refused outright; the SameSite cookie already
  // keeps other sites' requests anonymous, this is the second lock.
  if (method !== "GET" && method !== "HEAD" && isCrossSite(request, url))
    return error("Cross-site request refused", 403, "cross_site");
  return { url, segments, method };
}

function isCrossSite(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  return (
    Boolean(origin && origin !== url.origin) ||
    request.headers.get("sec-fetch-site") === "cross-site"
  );
}

function errorResponse(e: unknown): Response {
  if (isAPIError(e)) {
    const body = e.body as { message?: string; code?: string } | undefined;
    return error(
      body?.message ?? e.message,
      e.statusCode,
      body?.code?.toLowerCase() ?? "auth_error",
    );
  }
  if (e instanceof SourceError) return error(e.message, e.status, e.code);
  if (e instanceof MailError) return error(e.message, 502, "mail");
  if (e instanceof AnalyticsError)
    return error(e.message, e.status, "analytics");
  console.error("[vestry] API error", e);
  return error(
    e instanceof Error ? e.message : "Unexpected error",
    500,
    "internal",
  );
}

// ------------------------------------------------------------------ users

/** What the /users routes work with: Better Auth's admin API, as the admin. */
interface UserAdmin {
  vestryAuth: VestryAuth;
  headers: Headers;
  /** The signed-in admin. */
  user: PublicUser;
  getUser(id: string): Promise<PublicUser | null>;
  adminCount(): Promise<number>;
}

function userAdmin(
  vestryAuth: VestryAuth,
  headers: Headers,
  user: PublicUser,
): UserAdmin {
  return {
    vestryAuth,
    headers,
    user,
    getUser: (id) => vestryAuth.users.get(id),
    adminCount: () => vestryAuth.users.adminCount(),
  };
}

async function listUsers({ vestryAuth }: UserAdmin) {
  await vestryAuth.ensureConfigAdmins();
  return json({ users: await vestryAuth.users.list() });
}

async function inviteUser(
  { vestryAuth, headers, user }: UserAdmin,
  request: Request,
): Promise<Response> {
  const { auth, toPublicUser, isConfigAdmin, sendInvite } = vestryAuth;
  const body = await readJson<{
    email?: string;
    name?: unknown;
    role?: Role;
  }>(request);
  const email = normalizeEmail(String(body.email ?? ""));
  if (!isEmailAddress(email))
    return error("Enter a valid email address.", 400, "invalid_email");
  const role: Role = isRole(body.role) ? body.role : "editor";
  const created = await auth.api.createUser({
    body: {
      email,
      name: trimmedName(body.name) || nameFromEmail(email),
      role: isConfigAdmin(email) ? "admin" : role,
    },
    headers,
  });
  const invited = toPublicUser(created.user);
  // The user exists from here on; a failed email must not hide them.
  let mailError: string | undefined;
  try {
    await sendInvite(user, invited);
  } catch (e) {
    mailError = e instanceof Error ? e.message : String(e);
    console.error("[vestry] invitation email failed", e);
  }
  return json({ user: invited, mailError }, { status: 201 });
}

async function updateUser(
  admin: UserAdmin,
  request: Request,
  id: string,
): Promise<Response> {
  const { auth } = admin.vestryAuth;
  const { headers } = admin;
  const body = await readJson<{ name?: unknown; role?: Role }>(request);
  const target = await admin.getUser(id);
  if (!target) return error("User not found.", 404, "not_found");
  if (body.role !== undefined && body.role !== target.role) {
    const refusal = await roleChangeRefusal(admin, target, body.role);
    if (refusal) return refusal;
    await auth.api.setRole({ body: { userId: id, role: body.role }, headers });
  }
  const name = trimmedName(body.name);
  if (name) {
    await auth.api.adminUpdateUser({
      body: { userId: id, data: { name } },
      headers,
    });
  }
  return json({ user: await admin.getUser(id) });
}

/** A name from a request body, trimmed; empty unless it is a string. */
function trimmedName(name: unknown): string {
  return typeof name === "string" ? name.trim() : "";
}

/** Why a user's role cannot change to `role`, if it cannot. */
async function roleChangeRefusal(
  admin: UserAdmin,
  target: PublicUser,
  role: unknown,
): Promise<Response | null> {
  if (!isRole(role)) return error("Unknown role.", 400, "invalid_role");
  if (target.origin === "config") {
    return error(
      "This address is listed as an admin in the Vestry config, so its role can only be changed there.",
      400,
      "config_admin",
    );
  }
  return lastAdminRefusal(admin, target);
}

/** Refuses to take away the last admin. */
async function lastAdminRefusal(
  admin: UserAdmin,
  target: PublicUser,
): Promise<Response | null> {
  if (target.role === "admin" && (await admin.adminCount()) <= 1) {
    return error(
      `${target.name} is the only admin. Make someone else an admin first.`,
      400,
      "last_admin",
    );
  }
  return null;
}

async function removeUser(admin: UserAdmin, id: string): Promise<Response> {
  if (id === admin.user.id)
    return error("You can't remove yourself.", 400, "self");
  const target = await admin.getUser(id);
  if (!target) return json({ ok: true });
  if (target.origin === "config") {
    return error(
      "This address is listed as an admin in the Vestry config. Remove it there first.",
      400,
      "config_admin",
    );
  }
  const refusal = await lastAdminRefusal(admin, target);
  if (refusal) return refusal;
  await admin.vestryAuth.auth.api.removeUser({
    body: { userId: id },
    headers: admin.headers,
  });
  return json({ ok: true });
}

async function resendInvite(admin: UserAdmin, id: string): Promise<Response> {
  const target = await admin.getUser(id);
  if (!target) return error("User not found.", 404, "not_found");
  await admin.vestryAuth.sendInvite(admin.user, target);
  return json({ user: target });
}

// ---------------------------------------------------------------- deploys

/** The build and deploy status of the branch's recent commits. */
async function deploys(
  config: VestryConfig,
  source: ContentSource,
  user: PublicUser,
): Promise<DeployStatus> {
  const settings = deploysConfig(config);
  if (!settings) return { available: false, reason: "disabled" };
  if (!source.recentCommits) return { available: false, reason: "local" };
  try {
    const commits = await source.recentCommits(DEPLOY_HISTORY);
    return deployStatus(commits, {
      check: settings.check,
      email: user.email,
    });
  } catch (e) {
    if (e instanceof SourceError && e.code === "checks_forbidden")
      return { available: false, reason: "permission" };
    throw e;
  }
}

// ---------------------------------------------------------------- content

async function contentRoute(
  request: Request,
  route: Route,
  source: ContentSource,
  service: ContentService,
): Promise<Response> {
  const { url, segments, method } = route;
  const [section, key] = segments;
  if (section === "status" && method === "GET") {
    return json({ head: await source.head(), source: source.info() });
  }
  if (section === "dashboard" && !key && method === "GET")
    return json(await buildDashboard(service));
  if (section === "collections" && key)
    return collectionRoute(request, route, key, source, service);
  if (section === "singletons" && key)
    return singletonRoute(request, route, key, service);
  if (section === "assets" && key)
    return assetsRoute(request, route, key, service);
  if (section === "file" && method === "GET") {
    const path = url.searchParams.get("path");
    if (!path) return error("Missing path", 400);
    return serveFile(service, path, request);
  }
  return notFound();
}

async function collectionRoute(
  request: Request,
  route: Route,
  key: string,
  source: ContentSource,
  service: ContentService,
): Promise<Response> {
  const { url, segments, method } = route;
  if (segments.length === 2 && method === "GET") {
    return json({
      entries: await service.listEntries(key),
      head: await source.head(),
    });
  }
  // Slugs can contain "/", so the entry is named in the query string.
  if (segments[2] === "references" && method === "GET") {
    const slug = url.searchParams.get("slug") ?? "";
    return json({ references: await service.referencesTo(key, slug) });
  }
  if (segments[2] === "entries")
    return entryRoute(request, route, key, service);
  return notFound();
}

async function entryRoute(
  request: Request,
  { segments, method }: Route,
  key: string,
  service: ContentService,
): Promise<Response> {
  const slug = segments.slice(3).join("/");
  if (!slug && method === "POST") {
    const input = await readJson<SaveEntryInput>(request);
    return json(await service.saveEntry(key, null, input), { status: 201 });
  }
  if (!slug) return notFound();
  if (method === "GET") {
    const entry = await service.getEntry(key, slug);
    return entry ? json(entry) : error("Entry not found", 404, "not_found");
  }
  if (method === "PUT") {
    const input = await readJson<SaveEntryInput>(request);
    return json(await service.saveEntry(key, slug, input));
  }
  if (method === "DELETE") return json(await service.deleteEntry(key, slug));
  return notFound();
}

async function singletonRoute(
  request: Request,
  { method }: Route,
  key: string,
  service: ContentService,
): Promise<Response> {
  if (method === "GET") return json(await service.getSingleton(key));
  if (method === "PUT") {
    const input = await readJson<SaveEntryInput>(request);
    return json(await service.saveSingleton(key, input));
  }
  return notFound();
}

async function assetsRoute(
  request: Request,
  { url, method }: Route,
  container: string,
  service: ContentService,
): Promise<Response> {
  const dir = url.searchParams.get("dir") ?? "";
  if (method === "GET") {
    const recursive = url.searchParams.get("all") === "1";
    return json(await service.listAssets(container, dir, { recursive }));
  }
  if (method === "POST") {
    const body = await readJson<{
      dir?: string;
      files: { name: string; base64: string }[];
    }>(request);
    return json(
      await service.uploadAssets(container, body.dir ?? dir, body.files ?? []),
      { status: 201 },
    );
  }
  if (method === "DELETE") {
    const body = await readJson<{ path: string }>(request);
    return json(await service.deleteAsset(container, body.path));
  }
  return notFound();
}

/** A Cloudflare D1 binding, by its shape (the type lives in workers-types). */
function isD1Like(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { prepare?: unknown }).prepare === "function" &&
    typeof (value as { batch?: unknown }).batch === "function" &&
    typeof (value as { exec?: unknown }).exec === "function"
  );
}

/** What signed-in users receive: everything the panel needs, minus mail settings. */
function clientConfig(config: VestryConfig): VestryConfig {
  const { mail: _mail, ...rest } = config;
  return rest;
}

/** What the sign-in page receives: branding only, no schema, no admin list. */
function publicConfig(config: VestryConfig): VestryConfig {
  return {
    name: config.name,
    logo: config.logo,
    signIn: config.signIn,
    siteUrl: config.siteUrl,
    repo: config.repo,
  };
}

async function serveFile(
  service: ContentService,
  path: string,
  request: Request,
): Promise<Response> {
  const file = await service.readFile(path);
  if (!file) return error("File not found", 404, "not_found");
  const etag = `"${file.sha}"`;
  // A 304 carries the Cache-Control too: the browser keeps the policy it
  // stored unless the revalidation replaces it, so an image cached before
  // the `&v=` URLs became immutable would otherwise revalidate forever.
  const cacheControl = fileCacheControl(file.sha, request);
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, "Cache-Control": cacheControl },
    });
  }
  const ext = extname(normalizePath(path));
  return new Response(file.bytes as BodyInit, {
    headers: {
      "Content-Type": MIME[ext] ?? "application/octet-stream",
      "Cache-Control": cacheControl,
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}

/**
 * A URL naming the file's blob SHA (`&v=`, as the panel builds them for
 * listed assets) always means the same bytes, so the browser may keep it
 * without asking again; this spares a Worker invocation per image each time
 * an asset grid opens. Without it, or when the file has changed since the
 * URL was made, the browser revalidates with the ETag. Private either way,
 * because the panel's files (all but the logo) are for signed-in users.
 */
function fileCacheControl(sha: string, request: Request): string {
  const version = new URL(request.url).searchParams.get("v");
  return version === sha
    ? "private, max-age=31536000, immutable"
    : "private, max-age=0, must-revalidate";
}
