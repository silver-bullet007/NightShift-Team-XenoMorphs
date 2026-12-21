/**
 * What changed since the keepers last finished a run.
 *
 * The baseline is a content fingerprint of every source file, saved at the end of a successful run
 * (`baseline.json` in the keeper's state directory). A run compares the tree against it, so the
 * keepers see exactly the work that arrived since they last caught up — whether it arrived by a
 * push, a merge, or an editor save. Nothing depends on a working Git checkout, and when there is one
 * its commit and branch are recorded alongside the change list.
 *
 * The baseline is written only after the docs and the tests have been updated, so a run that is
 * killed halfway through sees the same changes again when it is restarted.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { displayPath } from "./paths.mjs";

/** Directories a source walk never descends into. */
const SKIPPED_DIRECTORIES = Object.freeze(["node_modules", ".git", ".nightshift", "runs", "coverage", "dist"]);

/** The baseline file, inside the keeper's state directory. */
export const baselineFile = (stateDir) => join(stateDir, "baseline.json");

/** A path as the log and the agents see it: relative to the repository root, with forward slashes. */
export const repoPath = displayPath;

/** The sha-256 of a file's bytes, which is what two runs compare. */
export const fingerprint = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Every source file under `dir`, deepest-last, as absolute paths in a stable order. */
export function collectSourceFiles(dir, extensions) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.includes(entry.name)) found.push(...collectSourceFiles(full, extensions));
    } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
      found.push(full);
    }
  }
  return found;
}

/** Read the saved baseline, or an empty one on the keepers' first ever run. */
export function readBaseline(stateDir) {
  const file = baselineFile(stateDir);
  if (!existsSync(file)) return { files: {}, symbols: {}, savedAt: undefined, runs: 0 };
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Save the baseline a finished run leaves behind. */
export function writeBaseline(stateDir, baseline) {
  writeFileSync(baselineFile(stateDir), `${JSON.stringify(baseline, null, 2)}\n`);
  return baseline;
}

/** The `.git` directory of a checkout, following the `gitdir:` pointer a worktree leaves behind. */
function gitDir(root) {
  const candidate = join(root, ".git");
  if (!existsSync(candidate)) return undefined;
  if (statSync(candidate).isDirectory()) return candidate;
  const pointer = readFileSync(candidate, "utf8")
    .split("\n")
    .find((line) => line.startsWith("gitdir:"));
  if (pointer === undefined) return undefined;
  const resolved = resolve(root, pointer.slice("gitdir:".length).trim());
  return existsSync(resolved) ? resolved : undefined;
}

/** The commit a ref points at, from its loose ref file or from `packed-refs`. */
function commitOf(dir, ref) {
  const loose = join(dir, ref);
  if (existsSync(loose)) return readFileSync(loose, "utf8").trim();
  const packed = join(dir, "packed-refs");
  if (!existsSync(packed)) return undefined;
  for (const line of readFileSync(packed, "utf8").split("\n")) {
    const [commit, name] = line.trim().split(" ");
    if (name === ref) return commit;
  }
  return undefined;
}

/**
 * The commit and branch of the watched checkout, when it is a Git repository.
 *
 * Read out of `.git` itself rather than by running `git`: the keepers need two strings for the
 * stamp on a page, and a documentation pass should not depend on a binary being on the PATH, nor
 * spawn a process whose resolution the environment decides.
 */
export function gitRevision(root) {
  const dir = gitDir(root);
  if (dir === undefined || !existsSync(join(dir, "HEAD"))) return undefined;
  const head = readFileSync(join(dir, "HEAD"), "utf8").trim();
  const ref = head.startsWith("ref:") ? head.slice("ref:".length).trim() : undefined;
  const commit = ref === undefined ? head : commitOf(dir, ref);
  if (commit === undefined || !/^[0-9a-f]{7,64}$/.test(commit)) return undefined;
  return {
    commit: commit.slice(0, 7),
    branch: ref === undefined ? "detached" : ref.replace("refs/heads/", "")
  };
}

/**
 * Compare the tree against the baseline.
 *
 * @param options `root` of the checkout, `sourceDir` to walk, `extensions` to accept, the
 *   `baseline` to compare against and `maxFiles`, the most changed files one run takes on.
 * @returns `{ added, modified, removed, unchanged, truncated, files }`, where `files` holds the
 *   fingerprint and text of every added or modified file the run will work on.
 */
export function detectChanges({ root, sourceDir, extensions, baseline, maxFiles }) {
  const added = [];
  const modified = [];
  const unchanged = [];
  const files = {};
  const seen = new Set();

  for (const absolute of collectSourceFiles(sourceDir, extensions)) {
    const path = repoPath(root, absolute);
    const text = readFileSync(absolute, "utf8");
    const digest = fingerprint(text);
    seen.add(path);
    const previous = baseline.files?.[path];
    if (previous === digest) {
      unchanged.push(path);
      continue;
    }
    (previous === undefined ? added : modified).push(path);
    files[path] = { path, absolute, digest, text };
  }

  const removed = Object.keys(baseline.files ?? {}).filter((path) => !seen.has(path)).sort();
  const changed = [...added, ...modified];
  const taken = changed.slice(0, maxFiles);
  return {
    added,
    modified,
    removed,
    unchanged,
    truncated: changed.length - taken.length,
    files: Object.fromEntries(taken.map((path) => [path, files[path]]))
  };
}

/** Drop the removed paths from a map the baseline keeps. */
function withoutRemoved(map, removed) {
  const next = { ...map };
  for (const path of removed) delete next[path];
  return next;
}

/** The fingerprints a finished run saves: everything the baseline held, updated with this run's. */
export function nextFingerprints(baseline, { removed = [], fingerprints = {} }) {
  return withoutRemoved({ ...(baseline.files ?? {}), ...fingerprints }, removed);
}

/** The module summaries a finished run saves, so the next one can diff fields against them. */
export function nextSymbols(baseline, { removed = [], summaries = {} }) {
  return withoutRemoved({ ...(baseline.symbols ?? {}), ...summaries }, removed);
}
