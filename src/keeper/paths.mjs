/**
 * Where an agent's answer is allowed to write.
 *
 * Both keepers name the files they want changed, and both name them the way a reader would —
 * `docs/modules/runtime.md`, `test/keeper.test.mjs`. That text is input, not authority: it is
 * resolved inside the one directory the step is allowed to touch, the directory's own name is
 * dropped from the front if the answer repeated it, and anything that still points outside is
 * refused rather than written.
 */
import { basename, relative, resolve, sep } from "node:path";

/** `value` as a literal, for a regular expression. */
const literal = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Resolve `candidate` inside `root`.
 *
 * @returns the absolute path, or undefined when it resolves outside `root` (an absolute path, a
 *   `..` segment, a symlink-free escape of any shape).
 */
export function safeTarget(root, candidate) {
  const full = resolve(root, candidate.replace(/^[/\\]+/, ""));
  const inside = relative(root, full);
  if (inside === "" || inside.startsWith("..") || inside.split(sep).includes("..")) return undefined;
  return full;
}

/**
 * Resolve a path an agent wrote, inside `root`, tolerating the directory's own name at the front:
 * with `root` ending in `docs`, both `modules/x.md` and `docs/modules/x.md` land in the same place.
 */
export function childTarget(root, candidate) {
  const name = basename(root);
  const trimmed = String(candidate)
    .replace(/^(\.[/\\])+/, "")
    .replace(new RegExp(`^${literal(name)}[/\\\\]`), "");
  return safeTarget(root, trimmed);
}

/** A path as the logs and the agents see it: relative to `root`, with forward slashes. */
export const displayPath = (root, target) => relative(root, target).split(sep).join("/");
