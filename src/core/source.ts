/**
 * The content source abstraction. Vestry reads and writes files through one
 * of these; the control panel never touches storage directly.
 *
 * Two implementations ship today:
 *  - `LocalSource` – the project directory on disk (used by `astro dev`).
 *  - `GitHubSource` – the GitHub REST (Git Data) API.
 *
 * Other git hosts (GitLab, Gitea, a bare git remote) would implement the same
 * interface.
 */

export interface TreeEntry {
  /** Repository-relative path, posix separators. */
  path: string;
  /** Git blob SHA (or a content hash for sources without git). */
  sha: string;
  size?: number;
}

export interface FileData {
  bytes: Uint8Array;
  sha: string;
}

export type FileChange =
  | {
      path: string;
      content: string | Uint8Array;
      encoding?: "utf-8" | "binary";
    }
  | { path: string; delete: true };

export interface CommitInfo {
  /** The resulting commit (or head) identifier. */
  sha: string;
  /** Link to the commit, if the source has one. */
  url?: string;
}

export interface CommitOptions {
  message: string;
  /** Who made the change; sources that commit as a service account credit them (e.g. as a co-author). */
  author?: { name: string; email: string };
  /**
   * The head the caller's reads were made at, for the commit to build on.
   * If the branch has moved past it, nothing is written and the commit
   * fails with a `BranchMovedError`, so a change checked against one
   * version is never applied on top of another. Without it, the commit
   * builds on the current head.
   */
  expectedHead?: string;
}

export interface SourceInfo {
  kind: "local" | "github";
  /** Human description, e.g. `iBelieve/mluther.org@master` or the local directory. */
  label: string;
  branch?: string;
  /** Link to browse the source, if any. */
  url?: string;
}

/** A check run on a commit, as the source reports it. */
export interface SourceCheckRun {
  name: string;
  status: "queued" | "in_progress" | "completed";
  /** Lowercase GitHub conclusion (`success`, `failure`, …) once completed. */
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** Link to the build (Cloudflare's dashboard for Workers Builds). */
  url: string | null;
}

/** A commit on the branch, newest first, with its check runs. */
export interface SourceCommit {
  sha: string;
  /** First line of the message. */
  title: string;
  /** The full message (for its `Co-authored-by` trailers). */
  message: string;
  date: string;
  url: string | null;
  author: { name: string; email: string | null };
  checks: SourceCheckRun[];
}

/** Where a source reads. */
export interface ReadOptions {
  /**
   * The commit to read at, as `head()` returned it, rather than the current
   * head. Sources without history (local files) read what is there.
   */
  at?: string;
}

export interface ContentSource {
  info(): SourceInfo;
  /** Current head commit SHA. Local sources return a synthetic value. */
  head(): Promise<string>;
  /** All files under `directory` (recursive). */
  list(directory: string, options?: ReadOptions): Promise<TreeEntry[]>;
  /** Read a file, or null if it doesn't exist. */
  read(path: string, options?: ReadOptions): Promise<FileData | null>;
  /** Apply a set of changes as one commit. */
  commit(changes: FileChange[], options: CommitOptions): Promise<CommitInfo>;
  /**
   * The branch's latest commits, newest first, with their check runs. For
   * the deploy status; sources without builds leave it out.
   */
  recentCommits?(limit: number): Promise<SourceCommit[]>;
  /**
   * Starts loading what a request is about to need (`"head"`: the branch
   * head, `"token"`: only the credentials), so it overlaps the sign-in
   * check. The promise settles once the load has; the API awaits it before
   * answering, since on a Worker a load the response leaves behind is
   * cancelled. Failures are left for the real read.
   */
  prefetch?(what: "head" | "token"): Promise<void> | void;
}

export class SourceError extends Error {
  constructor(
    message: string,
    public status = 500,
    public code = "source_error",
  ) {
    super(message);
    this.name = "SourceError";
  }
}

/**
 * A commit refused because the branch moved while it was being made.
 * Nothing was written; the change can be checked and made again on the
 * new head.
 */
export class BranchMovedError extends SourceError {
  constructor() {
    super("The branch changed while saving.", 409, "conflict");
    this.name = "BranchMovedError";
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? encoder.encode(content) : content;
}

export function toText(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

/** Git blob SHA-1 of the given content: `sha1("blob <len>\0" + bytes)`. */
export async function gitBlobSha(
  content: string | Uint8Array,
): Promise<string> {
  const bytes = toBytes(content);
  const header = encoder.encode(`blob ${bytes.byteLength}\0`);
  const buf = new Uint8Array(header.byteLength + bytes.byteLength);
  buf.set(header, 0);
  buf.set(bytes, header.byteLength);
  const digest = await crypto.subtle.digest("SHA-1", buf);
  return hex(new Uint8Array(digest));
}

export function hex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export function base64Encode(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined")
    return Buffer.from(bytes).toString("base64");
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64Decode(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (typeof Buffer !== "undefined")
    return new Uint8Array(Buffer.from(clean, "base64"));
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Wraps a source so every commit carries `author` unless the caller set one. */
export function withAuthor(
  source: ContentSource,
  author: { name: string; email: string },
): ContentSource {
  return {
    info: () => source.info(),
    head: () => source.head(),
    list: (directory, options) => source.list(directory, options),
    read: (path, options) => source.read(path, options),
    commit: (changes, options) =>
      source.commit(changes, { author, ...options }),
    recentCommits: source.recentCommits?.bind(source),
    prefetch: source.prefetch?.bind(source),
  };
}

/**
 * Wraps a source so it reads at commit `head` and commits on it: a commit
 * after the branch has moved fails with a `BranchMovedError`, so what was
 * read is what the commit replaces.
 */
export function pinnedTo(source: ContentSource, head: string): ContentSource {
  return {
    info: () => source.info(),
    head: () => Promise.resolve(head),
    list: (directory, options) =>
      source.list(directory, { at: head, ...options }),
    read: (path, options) => source.read(path, { at: head, ...options }),
    commit: (changes, options) =>
      source.commit(changes, { expectedHead: head, ...options }),
    recentCommits: source.recentCommits?.bind(source),
    prefetch: source.prefetch?.bind(source),
  };
}
