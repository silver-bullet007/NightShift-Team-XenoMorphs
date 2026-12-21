/**
 * Applying the unit test changes the mender decided on.
 *
 * The agent's answer is checked before any of it lands: the file has to be inside the test
 * directory, it has to exist, and the snippet to replace has to appear in it exactly once. Anything
 * else is refused and reported, because a test rewritten from an approximate match is worse than a
 * test nobody touched.
 *
 * The edits are planned in full before the first byte is written, so a refused edit cannot leave a
 * file half-mended, and every file this changes is copied into the keeper's backup directory first,
 * under the stamp of the run that changed it, so one copy puts the old tests back.
 */
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { childTarget, displayPath } from "./paths.mjs";

/** Why an edit was refused. */
const REASONS = Object.freeze({
  outside: "path is outside the test directory",
  missing: "no such test file",
  exists: "a file with that path already exists",
  empty: "find is empty",
  absent: "find does not appear in the file",
  ambiguous: "find appears more than once; quote more of the file",
  blank: "contents are empty"
});

/** A test path as it is reported: the same repository-relative path the mender was given. */
const testPath = (root, target) => displayPath(root, target);

/** Copy a file into this run's backup directory before it is changed. */
function backup(target, { testDir, backupDir }) {
  const copy = join(backupDir, displayPath(testDir, target));
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(target, copy);
  return copy;
}

/** Resolve one edit against the file it claims to change. */
function resolveEdit(edit, testDir) {
  const target = childTarget(testDir, String(edit.path ?? ""));
  if (target === undefined) return { reason: REASONS.outside };
  if (!existsSync(target)) return { reason: REASONS.missing };
  const find = String(edit.find ?? "");
  if (find === "") return { reason: REASONS.empty };
  return { target, find };
}

/** The outcome of replacing `find` once in `text`. */
function replaceOnce(text, find, replace) {
  const parts = text.split(find);
  if (parts.length === 1) return { reason: REASONS.absent };
  if (parts.length > 2) return { reason: REASONS.ambiguous };
  return { text: parts.join(String(replace ?? "")) };
}

/** One edit, against the text the edits before it already produced for that file. */
function planEdit(edit, { testDir, texts, readFile }) {
  const resolved = resolveEdit(edit, testDir);
  if (resolved.reason !== undefined) return resolved;
  const current = texts.get(resolved.target) ?? readFile(resolved.target);
  const outcome = replaceOnce(current, resolved.find, edit.replace);
  return { ...outcome, target: resolved.target };
}

/**
 * Plan every edit of one answer, without writing anything.
 *
 * @returns `{ texts, applied, rejected }`, where `texts` holds the finished text of each file the
 *   edits reached, with every edit for that file already folded in.
 */
function planEdits(edits, { testDir, root, readFile }) {
  const texts = new Map();
  const applied = [];
  const rejected = [];
  for (const edit of edits) {
    const planned = planEdit(edit, { testDir, texts, readFile });
    if (planned.reason !== undefined) {
      const path = planned.target === undefined ? String(edit.path) : testPath(root, planned.target);
      rejected.push({ path, reason: planned.reason });
      continue;
    }
    texts.set(planned.target, planned.text);
    applied.push({
      path: testPath(root, planned.target),
      reason: String(edit.reason ?? "no reason given"),
      bytes: planned.text.length
    });
  }
  return { texts, applied, rejected };
}

/** Write the planned text of each file, keeping a copy of what it replaced. */
function writePlannedEdits(texts, { testDir, backupDir }) {
  for (const [target, text] of texts) {
    backup(target, { testDir, backupDir });
    writeFileSync(target, text);
  }
}

/** Why a new test file cannot be created, or undefined when it can. */
function pickCreateRefusal(target, contents) {
  if (target === undefined) return REASONS.outside;
  if (existsSync(target)) return REASONS.exists;
  if (contents.trim() === "") return REASONS.blank;
  return undefined;
}

/** Create the test files the mender asked for, and report the ones it may not create. */
function createTests(newTests, { testDir, root, apply }) {
  const created = [];
  const rejected = [];
  for (const test of newTests) {
    const target = childTarget(testDir, String(test.path ?? ""));
    const contents = String(test.contents ?? "");
    const reason = pickCreateRefusal(target, contents);
    if (reason !== undefined) {
      rejected.push({ path: String(test.path), reason });
      continue;
    }
    if (apply) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents.endsWith("\n") ? contents : `${contents}\n`);
    }
    created.push({ path: testPath(root, target), reason: String(test.reason ?? "no reason given") });
  }
  return { created, rejected };
}

/**
 * Apply one mender answer.
 *
 * @param options `testDir` the tests live in, `root` the reported paths are relative to, the parsed
 *   `brief`, the `backupDir` for this run, a `readFile` to load a test's current text, and `apply` —
 *   `false` checks and reports without writing.
 * @returns `{ applied, created, rejected, unresolved, backupDir }`.
 */
export function applyTestUpdates({ testDir, root = testDir, brief, backupDir, readFile, apply }) {
  const plan = planEdits(brief.edits ?? [], { testDir, root, readFile });
  if (apply) writePlannedEdits(plan.texts, { testDir, backupDir });
  const creations = createTests(brief.newTests ?? [], { testDir, root, apply });
  return {
    applied: plan.applied,
    created: creations.created,
    rejected: [...plan.rejected, ...creations.rejected],
    unresolved: (brief.unresolved ?? []).map((item) => ({
      path: String(item.path ?? "unknown"),
      reason: String(item.reason ?? "no reason given")
    })),
    backupDir: apply && plan.texts.size > 0 ? backupDir : undefined
  };
}

export { REASONS as TEST_EDIT_REFUSALS };
