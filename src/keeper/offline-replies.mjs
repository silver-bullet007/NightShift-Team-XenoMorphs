/**
 * The keyless stand-in for both keepers.
 *
 * With no model named in `OMEGA_LIVE_MODEL` the pipeline still has to answer both contracts, so this
 * module writes them from the brief itself: the documentation it produces is the change report laid
 * out as pages, and the test edits it proposes are the one case a program can be sure of — a field
 * that was renamed, swapped on the single line of a test that mentions it. Everything less certain
 * is reported as unresolved rather than guessed at.
 *
 * It is what makes the whole pipeline, and its tests, run with no API key and no network. Name a
 * real model and the same prompts go to it instead, and it does the reasoning this cannot.
 */
import { jsonSlice } from "../lib/json-text.mjs";
import { DOC_TASK, TEST_TASK } from "./agents.mjs";

/** What each kind of change means for the code that calls it. */
const IMPACT = Object.freeze({
  new_module: "New module; nothing called it before.",
  exports_added: "New exports; existing callers are unaffected.",
  exports_removed: "Callers and tests that import these names break.",
  params: "Callers pass arguments in a different shape.",
  fields_added: "New fields; a test that asserts the whole object has to include them.",
  fields_removed: "A test that reads or asserts these fields breaks.",
  fields_renamed: "Every mention of the old field name has to become the new one."
});

/** A docs path for one module: `docs/modules/<flattened source path>.md`. */
export const docPathFor = (docsDir, path) =>
  `${docsDir}/modules/${path.replace(/^src\//, "").replace(/[/\\]/g, "-").replace(/\.[^.]+$/, "")}.md`;

/** One exported symbol, as a documentation line. */
function exportLine(item) {
  const takes = item.params.length === 0 ? "" : ` — takes ${item.params.join(", ")}`;
  return `- \`${item.name}\` (${item.kind})${takes}`;
}

/** One module's page. */
function documentFor(docsDir, module) {
  const fields = Object.entries(module.fields ?? {});
  const sections = [
    { heading: "What it is", body: module.title ?? "No module comment yet; add one at the top of the file." },
    {
      heading: "Exports",
      body: module.exports.length === 0 ? "This module exports nothing." : module.exports.map(exportLine).join("\n")
    }
  ];
  if (fields.length > 0) {
    sections.push({
      heading: "Data fields",
      body: fields.map(([label, keys]) => `- \`${label}\`: ${keys.join(", ")}`).join("\n")
    });
  }
  if ((module.changes ?? []).length > 0) {
    sections.push({
      heading: "What changed in this run",
      body: module.changes.map((item) => `- **${item.change}** \`${item.symbol}\`: ${item.detail}`).join("\n")
    });
  }
  return { path: docPathFor(docsDir, module.path), title: module.path, sections };
}

/** The documentation keeper's answer, written from the brief. */
export function offlineDocBrief(brief) {
  const modules = brief.modules ?? [];
  const apiChanges = modules.flatMap((module) =>
    (module.changes ?? []).map((item) => ({
      path: module.path,
      symbol: item.symbol,
      change: item.change,
      detail: item.detail,
      impact: IMPACT[item.change] ?? "Unclassified change; read the module."
    }))
  );
  return {
    summary: `${modules.length} module(s) changed, ${apiChanges.length} API change(s) recorded.`,
    apiChanges,
    documents: modules.map((module) => documentFor(brief.docsDir ?? "docs", module)),
    onboarding: modules.map(
      (module) => `\`${module.path}\` — ${module.title ?? "no module comment yet"} (${module.exports.length} exports).`
    )
  };
}

/** Every identifier a change record's detail names, in the order it names them. */
const identifiersIn = (detail) => String(detail ?? "").match(/[A-Za-z_$][\w$]*/g) ?? [];

/** The lines of `text` that mention `name` as a whole word. */
function mentionLines(text, name) {
  const word = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  return text.split("\n").filter((line) => word.test(line));
}

/** The rename edits that are certain: one mentioning line, appearing once in the file. */
function renameEdits(record, tests) {
  const [before, after] = identifiersIn(record.detail);
  if (before === undefined || after === undefined) return { edits: [], unresolved: [] };
  const edits = [];
  const unresolved = [];
  for (const test of tests) {
    const lines = mentionLines(test.text, before);
    for (const line of lines) {
      if (test.text.split(line).length !== 2) {
        unresolved.push({ path: test.path, reason: `\`${before}\` appears on repeated lines; edit it by hand` });
        continue;
      }
      edits.push({
        path: test.path,
        find: line,
        replace: line.replaceAll(before, after),
        reason: `${record.symbol}: ${before} was renamed to ${after}`
      });
    }
  }
  return { edits, unresolved };
}

/** Tests that mention a changed name, for a change this stand-in will not edit on its own. */
function unresolvedFor(record, tests) {
  const names = [...identifiersIn(record.symbol), ...identifiersIn(record.detail)];
  const touched = tests.filter((test) => names.some((name) => mentionLines(test.text, name).length > 0));
  return touched.map((test) => ({
    path: test.path,
    reason: `${record.change} on \`${record.symbol}\` (${record.detail}) reaches this test; a model, or a person, has to decide the new assertion`
  }));
}

/** The test mender's answer, written from the brief. */
export function offlineTestBrief(brief) {
  const tests = brief.tests ?? [];
  const edits = [];
  const unresolved = [];
  for (const record of brief.apiChanges ?? []) {
    if (record.change === "fields_renamed") {
      const outcome = renameEdits(record, tests);
      edits.push(...outcome.edits);
      unresolved.push(...outcome.unresolved);
    } else if (record.change !== "new_module" && record.change !== "exports_added") {
      unresolved.push(...unresolvedFor(record, tests));
    }
  }
  return {
    summary: `${edits.length} test edit(s) certain, ${unresolved.length} left for review.`,
    edits,
    newTests: [],
    unresolved
  };
}

/** The keeper reply for a prompt, or undefined when the prompt is not a keeper prompt. */
export function offlineKeeperReply(text) {
  const task = /task=(\w+)/.exec(text)?.[1];
  if (task !== DOC_TASK && task !== TEST_TASK) return undefined;
  const slice = jsonSlice(text);
  const brief = slice === undefined ? {} : JSON.parse(slice);
  const answer = task === DOC_TASK ? offlineDocBrief(brief) : offlineTestBrief(brief);
  return JSON.stringify(answer);
}
