/**
 * Tiny JSON-lines helpers, the local stand-in for the reference repo's
 * `examples/cookbook/_shared/fixtures.mjs`. Every external call the team makes is appended here as
 * one line, so a test (or you) can count how often each system was really called across a crash and
 * a resume.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

/** Append one JSON value as a line, creating the parent directory on the way. */
export function appendJsonLine(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(value)}\n`);
}

/** Append one line of plain text, creating the parent directory on the way. */
export function appendLine(file, line) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${line}\n`);
}

/**
 * Every non-empty line of a file; a file that does not exist yet reads as no lines.
 *
 * A leading byte-order mark is dropped: the watcher reads logs written by other programs, and a BOM
 * on the first line would otherwise make it unparseable as JSON.
 */
export function readLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .replace(/^\uFEFF/, "")
    .split("\n")
    .filter((line) => line.trim() !== "");
}

/** Read every JSON line of a file; a file that does not exist yet reads as no lines. */
export function readJsonLines(file) {
  return readLines(file).map((line) => JSON.parse(line));
}

/** True when this module's URL is the process entry point, so a file can be both library and CLI. */
export function isMain(importMetaUrl, argv = process.argv) {
  if (argv[1] === undefined) return false;
  return importMetaUrl === pathToFileURL(argv[1]).href;
}
