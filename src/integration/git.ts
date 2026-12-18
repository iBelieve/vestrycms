import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { VestryConfig } from "../config/types.js";

/**
 * The top of the git checkout that holds `dir`: the nearest folder, `dir`
 * itself or above it, with a `.git` (a directory, or the file a worktree or
 * submodule has). Null outside git, as when a build copies the project out
 * of its checkout.
 */
export function findGitRoot(dir: string): string | null {
  for (let current = path.resolve(dir); ;) {
    if (existsSync(path.join(current, ".git"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * `dir` and the folders above it, nearest first, up to and including
 * `top`. Only `dir` when `top` is null or does not hold it.
 */
export function foldersUpTo(dir: string, top: string | null): string[] {
  const start = path.resolve(dir);
  const end = top && path.resolve(top);
  const relative = end ? path.relative(end, start) : "";
  if (!end || relative.startsWith("..") || path.isAbsolute(relative))
    return [start];
  const folders = [start];
  for (let current = start; current !== end;) {
    current = path.dirname(current);
    folders.push(current);
  }
  return folders;
}

/** `dir`'s path from `top`, with `/` separators; `""` when they are the same. */
export function pathFrom(top: string, dir: string): string {
  return path
    .relative(path.resolve(top), path.resolve(dir))
    .split(path.sep)
    .join("/");
}

/**
 * The config with `repo.directory` filled in: the Astro project's folder in
 * its git checkout, for a site in a monorepo. A directory the config names
 * is kept. Outside git, or in a checkout of another repository (no remote
 * names `repo.name`, as for a project copied into a folder that some other
 * checkout holds), the site is taken to be at its repository's root, with
 * a warning when that guess skips a folder.
 */
export function withRepoDirectory(
  config: VestryConfig,
  root: string,
  warn: (line: string) => void = () => {},
): VestryConfig {
  if (config.repo.directory !== undefined) return config;
  const top = findGitRoot(root);
  const directory = top ? pathFrom(top, root) : "";
  if (!top || !directory) return config;
  if (!remoteUrls(top).some((url) => namesRepository(url, config.repo.name))) {
    warn(
      `The git checkout at ${top} has no remote for the repository ${config.repo.owner}/${config.repo.name}, so the site is taken to be at the repository's root. Set repo.directory if it is in a folder (such as "${directory}").`,
    );
    return config;
  }
  return { ...config, repo: { ...config.repo, directory } };
}

/**
 * The remote URLs in a checkout's git config. `.git` is the git directory,
 * or (in a worktree or submodule) a file that points to it; a worktree's
 * config is in the common directory it names.
 */
function remoteUrls(top: string): string[] {
  try {
    let gitDir = path.join(top, ".git");
    if (statSync(gitDir).isFile()) {
      const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(
        readFileSync(gitDir, "utf8"),
      );
      if (!pointer) return [];
      gitDir = path.resolve(top, pointer[1]);
      const common = path.join(gitDir, "commondir");
      if (existsSync(common))
        gitDir = path.resolve(gitDir, readFileSync(common, "utf8").trim());
    }
    const config = readFileSync(path.join(gitDir, "config"), "utf8");
    return [...config.matchAll(/^\s*url\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]);
  } catch {
    return [];
  }
}

/** Whether a remote URL is a repository named `name` (any owner, so a fork counts). */
function namesRepository(url: string, name: string): boolean {
  const last = url
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .at(-1);
  return last?.toLowerCase() === name.toLowerCase();
}
