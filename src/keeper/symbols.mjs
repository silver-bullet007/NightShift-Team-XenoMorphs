/**
 * What a source file offers, and what changed about it.
 *
 * This is a deliberately small reader, not a parser: it records the exported functions, constants
 * and classes of a module, the parameters each one takes, and the field names of the object
 * literals that describe data — an Omega tool's `inputSchema`, a frozen defaults object. That is
 * exactly the shape of change that forces a unit test to be edited: a field renamed, a field
 * dropped, a parameter added, an export gone. Prose about behaviour is the agents' job, not this
 * module's.
 */

/** The symbol kinds this reader records. */
export const SYMBOL_KINDS = Object.freeze({ function: "function", constant: "constant", class: "class" });

/** Field maps worth tracking by name, because a test asserts against their keys. */
const TRACKED_FIELD_KEYS = Object.freeze(["inputSchema", "arguments", "defaults"]);

/** The characters that open and close a nesting level, and the three string delimiters. */
const OPENERS = Object.freeze(["{", "[", "("]);
const CLOSERS = Object.freeze(["}", "]", ")"]);
const QUOTES = Object.freeze(['"', "'", "`"]);

/** One JavaScript identifier, whole. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const EXPORTED_FUNCTION = /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/gm;
const EXPORTED_CONSTANT = /^export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(\([^)]*\))?/gm;
const EXPORTED_CLASS = /^export\s+class\s+([A-Za-z_$][\w$]*)/gm;

/**
 * Every `{ ... }` group of a parameter list, as the single name `options`: a destructured parameter
 * is one argument however many fields it names, and a change inside it shows up as a field change.
 * Written as a scan rather than a pattern, so a list with an unclosed brace costs one pass.
 */
export function collapseBraces(list) {
  let collapsed = "";
  let depth = 0;
  for (const character of list) {
    if (character === "{") {
      if (depth === 0) collapsed += "options";
      depth += 1;
    } else if (character === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) collapsed += character;
  }
  return collapsed;
}

/** Parameter names of a parameter list, with defaults and destructuring reduced to their names. */
export function parameterNames(list) {
  if (list === undefined || list.trim() === "") return [];
  return collapseBraces(list)
    .split(",")
    .map((part) => part.split("=")[0].trim())
    .filter((part) => part !== "")
    .map((part) => part.replace("...", ""));
}

/**
 * The balanced `{ ... }` block that starts at `open`, with quoted text skipped so a brace inside a
 * string does not close it early. Returns an empty string when the block never closes.
 */
export function readBlock(text, open) {
  let depth = 0;
  let quote;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== undefined) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") quote = character;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  return "";
}

/**
 * `block` with every quoted string reduced to the identifier it held, or to `_` when it held
 * anything else.
 *
 * A quoted key (`"size":`) stays readable, while a brace, a colon or a comma inside a description
 * can no longer be mistaken for code. A backslash escapes the character after it, so a quote inside
 * a string never ends it.
 */
export function stripStrings(block) {
  let stripped = "";
  let quote;
  let held = "";
  for (let index = 0; index < block.length; index += 1) {
    const character = block[index];
    if (quote === undefined) {
      if (QUOTES.includes(character)) {
        quote = character;
        held = "";
      } else stripped += character;
      continue;
    }
    if (character === "\\") index += 1;
    else if (character === quote) {
      stripped += IDENTIFIER.test(held) ? held : "_";
      quote = undefined;
    } else held += character;
  }
  return stripped;
}

/** The key a run of characters before a `:` ends with, or undefined when it is not an identifier. */
function pendingKey(pending) {
  const name = pending.trim().split(/[\s,]/).pop();
  return name !== undefined && IDENTIFIER.test(name) ? name : undefined;
}

/** The keys an object literal declares at its own level, in source order. */
export function topLevelKeys(block) {
  const keys = [];
  let depth = 0;
  let pending = "";
  for (const character of stripStrings(block)) {
    if (OPENERS.includes(character)) depth += 1;
    else if (CLOSERS.includes(character)) depth -= 1;
    else if (depth !== 1) pending = "";
    else if (character === ",") pending = "";
    else if (character !== ":") pending += character;
    else {
      const key = pendingKey(pending);
      if (key !== undefined) keys.push(key);
      pending = "";
    }
  }
  return keys;
}

/** Every tracked field map in a file, keyed by the nearest `name: "..."` before it. */
export function fieldMaps(text) {
  const maps = {};
  for (const key of TRACKED_FIELD_KEYS) {
    const marker = new RegExp(`\\b${key}\\s*:\\s*\\{`, "g");
    for (const match of text.matchAll(marker)) {
      const open = match.index + match[0].length - 1;
      const owner = [...text.slice(0, match.index).matchAll(/name\s*:\s*"([^"]+)"/g)].pop();
      const label = owner === undefined ? key : `${owner[1]}.${key}`;
      maps[label] = topLevelKeys(readBlock(text, open));
    }
  }
  return maps;
}

/** Every symbol a regular expression finds, as records of one kind. */
function matchSymbols(text, pattern, kind) {
  return [...text.matchAll(pattern)].map((match) => ({
    kind,
    name: match[1],
    params: parameterNames(kind === SYMBOL_KINDS.class ? "" : (match[2] ?? "").replace(/^\(|\)$/g, ""))
  }));
}

/**
 * The first sentence of a module's leading block comment, which is its one-liner.
 *
 * Read line by line rather than with a pattern across the newline: a comment that never gets to a
 * line of prose costs three string trims, not a backtracking scan of the whole file.
 */
export function moduleTitle(text) {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "/**") return undefined;
  const title = lines
    .slice(1, 4)
    .map((line) => line.trim().replace("*", "").trim())
    .find((line) => line !== "");
  return title === "" ? undefined : title;
}

/**
 * Summarize one module.
 *
 * @param path the module's repository-relative path.
 * @param text its source.
 * @returns `{ path, lines, title, exports, fields }`; `title` is the first line of the file's
 *   leading block comment, which is what the documentation agent uses as the module's one-liner.
 */
export function summarizeModule(path, text) {
  const title = moduleTitle(text);
  const exports = [
    ...matchSymbols(text, EXPORTED_FUNCTION, SYMBOL_KINDS.function),
    ...matchSymbols(text, EXPORTED_CONSTANT, SYMBOL_KINDS.constant),
    ...matchSymbols(text, EXPORTED_CLASS, SYMBOL_KINDS.class)
  ].sort((a, b) => a.name.localeCompare(b.name));
  return {
    path,
    lines: text.split("\n").length,
    ...(title === undefined ? {} : { title }),
    exports,
    fields: fieldMaps(text)
  };
}

/** The two lists' difference, in order: what `next` has that `previous` does not. */
const missingFrom = (next, previous) => next.filter((item) => !previous.includes(item));

/** One change record the agents read. */
const change = (path, symbol, kind, detail) => ({ path, symbol, change: kind, detail });

/** Parameter and field changes of the symbols both summaries share. */
function changedSymbols(path, previous, next) {
  const records = [];
  const before = new Map(previous.exports.map((item) => [item.name, item]));
  for (const item of next.exports) {
    const old = before.get(item.name);
    if (old === undefined) continue;
    if (old.params.join(",") !== item.params.join(",")) {
      records.push(change(path, item.name, "params", `(${old.params.join(", ")}) -> (${item.params.join(", ")})`));
    }
  }
  return records;
}

/**
 * Field maps that gained, lost or renamed keys. One key gone and one key arrived in the same map is
 * reported as a rename, because that is the change a unit test can be mended for exactly.
 */
function changedFields(path, previous, next) {
  const records = [];
  for (const [label, keys] of Object.entries(next.fields)) {
    const old = previous.fields?.[label];
    if (old === undefined) continue;
    const gained = missingFrom(keys, old);
    const lost = missingFrom(old, keys);
    if (gained.length === 1 && lost.length === 1) {
      records.push(change(path, label, "fields_renamed", `${lost[0]} -> ${gained[0]}`));
      continue;
    }
    if (gained.length > 0) records.push(change(path, label, "fields_added", gained.join(", ")));
    if (lost.length > 0) records.push(change(path, label, "fields_removed", lost.join(", ")));
  }
  return records;
}

/**
 * Compare a module's new summary with the one the baseline holds.
 *
 * @returns change records: `new_module`, `exports_added`, `exports_removed`, `params`,
 *   `fields_added`, `fields_removed` and `fields_renamed`. An `exports_removed`, `params`,
 *   `fields_removed` or `fields_renamed` record is the kind that makes a unit test stop compiling,
 *   or stop asserting what it was written to assert.
 */
export function diffModule(path, previous, next) {
  if (previous === undefined) return [change(path, path, "new_module", `${next.exports.length} exports`)];
  const names = (summary) => summary.exports.map((item) => item.name);
  const gained = missingFrom(names(next), names(previous));
  const lost = missingFrom(names(previous), names(next));
  return [
    ...(gained.length > 0 ? [change(path, path, "exports_added", gained.join(", "))] : []),
    ...(lost.length > 0 ? [change(path, path, "exports_removed", lost.join(", "))] : []),
    ...changedSymbols(path, previous, next),
    ...changedFields(path, previous, next)
  ];
}

/** Every identifier a change detail names: `old -> new` and `a, b` both read as their names. */
const identifiersIn = (text) => String(text ?? "").match(/[A-Za-z_$][\w$]*/g) ?? [];

/** The name a record's symbol carries: a field label's last segment, never a module path. */
function symbolName(symbol) {
  const value = String(symbol ?? "");
  if (value.includes("/") || value.includes("\\")) return undefined;
  const last = value.split(".").pop();
  return IDENTIFIER.test(last ?? "") ? last : undefined;
}

/**
 * The symbol names a change record is about, for the test mapper to search for.
 *
 * A `new_module` record contributes none: nothing called the module before it existed, so no test
 * can need mending for it.
 */
export function changedNames(records) {
  const names = new Set();
  for (const record of records) {
    if (record.change === "new_module") continue;
    const symbol = symbolName(record.symbol);
    if (symbol !== undefined) names.add(symbol);
    for (const name of identifiersIn(record.detail)) names.add(name);
  }
  return [...names].sort();
}
