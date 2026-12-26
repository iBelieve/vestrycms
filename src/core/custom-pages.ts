/**
 * Custom pages (`customPages` in the config): pages of the site's own in the
 * control panel. Vestry checks who may open one and hands its requests to
 * the site's handler. Shared with the browser, so free of server imports.
 */
import type { CustomPageConfig } from "../config/types.js";
import type { PublicUser } from "./roles.js";

/** A request to a custom page's API, from a user who may open the page. */
export interface PageRequest {
  request: Request;
  /** The path below the page's API: `["orders", "12"]` for `orders/12`. */
  path: string[];
  user: PublicUser;
}

/** Answers a custom page's requests: a `Response`, or a value sent as JSON. */
export type PageHandler = (request: PageRequest) => unknown;

/** Loads each page's handler module, by the page's key. */
export type PageHandlers = Record<
  string,
  () => Promise<{ default: PageHandler }>
>;

/** Thrown by a handler to answer with a message the panel shows. */
export class PageError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = "PageError";
  }
}

/** Whether a user may open a page: admins any, editors those that say so. */
export function mayOpenPage(page: CustomPageConfig, user: PublicUser) {
  return user.role === "admin" || page.role === "editor";
}

/** The request header that names the user in `astro dev` (see `withDevUser`). */
export const DEV_USER_HEADER = "x-vestry-dev-user";

/** The user the dev server's middleware found signed in, if any. */
export function devUser(request: Request): PublicUser | null {
  const header = request.headers.get(DEV_USER_HEADER);
  return header ? (JSON.parse(decodeURIComponent(header)) as PublicUser) : null;
}

/** Runs a page's handler and makes a response of what it returns or throws. */
export async function answerPage(
  load: PageHandlers[string],
  request: PageRequest,
): Promise<Response> {
  const { default: handler } = await load();
  try {
    const answer = await handler(request);
    if (answer instanceof Response) return answer;
    if (answer === undefined || answer === null)
      return reply({ error: { message: "Not found", code: "not_found" } }, 404);
    return reply(answer, 200);
  } catch (e) {
    // By name: the site's copy of this module may not be the API's.
    if (!(e instanceof Error) || e.name !== "PageError") throw e;
    const { status } = e as PageError;
    return reply({ error: { message: e.message, code: "page" } }, status);
  }
}

const reply = (data: unknown, status: number) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
