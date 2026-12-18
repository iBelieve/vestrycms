import { existsSync } from "node:fs";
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
 * is kept; outside git, the site is taken to be at the repository's root.
 */
export function withRepoDirectory(
  config: VestryConfig,
  root: string,
): VestryConfig {
  if (config.repo.directory !== undefined) return config;
  const top = findGitRoot(root);
  const directory = top ? pathFrom(top, root) : "";
  return directory
    ? { ...config, repo: { ...config.repo, directory } }
    : config;
}
