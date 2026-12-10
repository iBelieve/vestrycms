/**
 * The `.prettierignore` matcher against git itself: for gitignore-style
 * patterns and paths, it must ignore the files `git check-ignore` does.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ignoreMatcher } from "../src/core/ignore.js";

// A case runs git once, a few milliseconds.
const runs = Number(process.env.FC_RUNS) || 200;
fc.configureGlobal({ numRuns: runs });
vi.setConfig({ testTimeout: Math.max(5_000, runs * 20) });

const repo = mkdtempSync(path.join(tmpdir(), "vestry-ignore-"));
execFileSync("git", ["init", "-q", repo]);
afterAll(() => rmSync(repo, { recursive: true, force: true }));

/** The paths `git check-ignore` reports as ignored by these patterns. */
function gitIgnored(patterns: string, paths: string[]): Set<string> {
  writeFileSync(path.join(repo, ".gitignore"), patterns);
  try {
    // Only these patterns: not the user's own ignore file (core.excludesFile,
    // by default ~/.config/git/ignore).
    const out = execFileSync(
      "git",
      [
        "-C",
        repo,
        "-c",
        `core.excludesFile=${devNull}`,
        "check-ignore",
        "--no-index",
        "--stdin",
      ],
      { input: paths.join("\n") + "\n", encoding: "utf8" },
    );
    return new Set(out.split("\n").filter(Boolean));
  } catch (e) {
    // Exit status 1: nothing is ignored.
    if ((e as { status?: number }).status === 1) return new Set();
    throw e;
  }
}

const name = fc.constantFrom("a", "b", "ab", "a.md", "b.mdx", "x.txt", "dir");
const pathArb = fc
  .array(name, { minLength: 1, maxLength: 3 })
  .map((parts) => parts.join("/"));

/** A pattern made of names and the pieces of gitignore syntax. */
const patternArb = fc
  .tuple(
    fc.constantFrom("", "", "!", "/"),
    fc.array(
      fc.oneof(
        name,
        fc.constantFrom("*", "**", "?", "*.md", "a*", "[ab]", "[!a]*"),
      ),
      { minLength: 1, maxLength: 3 },
    ),
    fc.constantFrom("", "", "/"),
  )
  .map(([lead, parts, trail]) => `${lead}${parts.join("/")}${trail}`);

describe("ignore matcher", () => {
  it("ignores what git ignores", () => {
    fc.assert(
      fc.property(
        fc.array(patternArb, { minLength: 1, maxLength: 4 }),
        fc.uniqueArray(pathArb, { minLength: 1, maxLength: 6 }),
        (patterns, paths) => {
          const source = patterns.join("\n") + "\n";
          const ignored = ignoreMatcher(source);
          const byGit = gitIgnored(source, paths);
          expect(paths.filter((p) => ignored(p))).toEqual(
            paths.filter((p) => byGit.has(p)),
          );
        },
      ),
    );
  });
});
