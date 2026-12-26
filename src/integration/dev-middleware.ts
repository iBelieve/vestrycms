import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable, pipeline } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { DEV_USER_HEADER } from "../core/custom-pages.js";
import type { PublicUser } from "../core/roles.js";

/**
 * Bridge a Node HTTP request to the Fetch API handler and write the Response
 * back. Used by the Vite dev server middleware.
 */
export function nodeToFetchHandler(
  handle: (request: Request) => Promise<Response>,
) {
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    next: (err?: unknown) => void,
  ) => {
    try {
      writeResponse(res, await handle(await toRequest(req)));
    } catch (e) {
      next(e);
    }
  };
}

/**
 * Lets a request on to the site's own server with the signed-in user in
 * `DEV_USER_HEADER`, which the API route trusts in dev only: that server
 * (workerd, say) can't read the dev server's sessions. Whatever the browser
 * sent under that name is dropped.
 */
export function withDevUser(
  currentUser: (request: Request) => Promise<PublicUser | null>,
) {
  return async (
    req: IncomingMessage,
    _res: ServerResponse,
    next: (err?: unknown) => void,
  ) => {
    try {
      const headers = new Headers();
      if (req.headers.cookie) headers.set("cookie", req.headers.cookie);
      const url = new URL(req.url ?? "/", originOf(req));
      const user = await currentUser(new Request(url, { headers }));
      setHeader(
        req,
        DEV_USER_HEADER,
        user && encodeURIComponent(JSON.stringify(user)),
      );
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** Replaces a request's header, in the raw list some servers read too. */
function setHeader(req: IncomingMessage, name: string, value: string | null) {
  delete req.headers[name];
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2)
    if (raw[i].toLowerCase() === name) raw.splice(i, 2);
  if (value === null) return;
  req.headers[name] = value;
  raw.push(name, value);
}

/** A Node request as a Fetch API request. */
async function toRequest(req: IncomingMessage): Promise<Request> {
  const url = new URL(req.url ?? "/", originOf(req));
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    // HTTP/2's pseudo-headers (`:method`, `:authority`) are not header names.
    if (k.startsWith(":")) continue;
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (typeof v === "string") headers.set(k, v);
  }
  const method = req.method ?? "GET";
  const body =
    method === "GET" || method === "HEAD" ? undefined : await readBody(req);
  return new Request(url, { method, headers, body });
}

/**
 * The origin the browser sees, which the API compares with the `Origin` of
 * writes: the scheme a proxy reports or the connection's own (TLS when Vite
 * serves HTTPS), and the host (HTTP/2's `:authority`).
 */
function originOf(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-proto"];
  const encrypted = (req.socket as { encrypted?: boolean } | undefined)
    ?.encrypted;
  const proto =
    typeof forwarded === "string"
      ? forwarded.split(",")[0].trim()
      : encrypted
        ? "https"
        : "http";
  const authority = req.headers[":authority"];
  const host =
    req.headers.host ??
    (typeof authority === "string" ? authority : "localhost");
  return `${proto}://${host}`;
}

async function readBody(req: IncomingMessage): Promise<BodyInit> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return new Uint8Array(Buffer.concat(chunks));
}

/** Write a Fetch API response to a Node response. */
function writeResponse(res: ServerResponse, response: Response) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    res.setHeader(key, value);
  });
  const cookies = response.headers.getSetCookie?.() ?? [];
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  if (response.body) {
    // pipeline, unlike pipe, ends the response if the body fails, rather
    // than leaving the error unhandled.
    pipeline(Readable.fromWeb(response.body as ReadableStream), res, () => {});
  } else {
    res.end();
  }
}
