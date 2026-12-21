/**
 * The keeper pipeline's tools: everything that reads or writes the repository.
 *
 * The agents decide; these steps act. Each one records what it did in the run log, so the folder
 * under `runs/` is a full account of the run even for the steps no model was involved in, and each
 * one is a separate superstep, so a checkpoint lands between every pair of them.
 *
 * `scan_changes` reads, `commit_baseline` writes the baseline only at the very end: a run that dies
 * in the middle therefore sees the same changes again when it is restarted, instead of marking work
 * done that it never did.
 */
import { readFileSync } from "node:fs";
import { tool } from "@future-agi/omega-core";
import { parseAgentJson } from "../lib/json-text.mjs";
import {
  collectSourceFiles,
  detectChanges,
  gitRevision,
  nextFingerprints,
  nextSymbols,
  readBaseline,
  repoPath,
  writeBaseline
} from "./changes.mjs";
import { writeDocumentation } from "./docs.mjs";
import { applyTestUpdates } from "./mend-tests.mjs";
import { changedNames, diffModule, summarizeModule } from "./symbols.mjs";

/** The tool names the keeper's registry holds, in pipeline order. */
export const KEEPER_TOOL_NAMES = Object.freeze([
  "scan_changes",
  "apply_doc_updates",
  "find_affected_tests",
  "apply_test_updates",
  "commit_baseline"
]);

/** How much of a changed module is quoted to the documentation keeper. */
const DOC_EXCERPT_BYTES = 1_600;

/** A whole-word matcher for a symbol name. */
const mentions = (text, name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text);

/**
 * Interrupt this step when the configuration names it: `failAt` throws, so the pass fails there and
 * leaves a checkpoint to continue from, and `hangAt` never returns, so a process can be killed in
 * the middle of it. Both exist so a recovery can be exercised on a real pass.
 */
async function interruptIfAsked(name, config) {
  if (config.failAt === name) throw new Error(`KEEPER_FAIL_AT=${name}: deliberate failure`);
  if (config.hangAt === name) await new Promise(() => setInterval(() => {}, 1_000));
}

/** The modules one run works on: their summary, what changed about them, and a quote of each. */
function describeModules(changes, baseline) {
  return Object.values(changes.files).map((file) => {
    const summary = summarizeModule(file.path, file.text);
    return {
      ...summary,
      changes: diffModule(file.path, baseline.symbols?.[file.path], summary),
      excerpt: file.text.slice(0, DOC_EXCERPT_BYTES)
    };
  });
}

/** The change report, as the text the documentation keeper is given. */
function docBrief(config, { modules, changes, revision }) {
  return JSON.stringify({
    docsDir: repoPath(config.root, config.docsDir),
    revision: revision ?? null,
    removed: changes.removed,
    modules
  });
}

/** A module summary as the baseline stores it: no change list, no quoted source. */
const storedSummary = ({ changes, excerpt, ...rest }) => rest;

/**
 * Build the keeper tools.
 *
 * @param config the resolved keeper configuration.
 * @param options `log` is the run log every tool records to, and `context` carries the run's
 *   timestamp, commit and backup directory into the writing steps.
 * @returns the tool definitions, ready for `ToolRegistry.register`.
 */
export function createKeeperTools(config, { log, context }) {
  const scanChanges = tool({
    name: "scan_changes",
    description: "Find the source files that changed since the keepers last finished, and what changed in them.",
    execute: async () => {
      await interruptIfAsked("scan_changes", config);
      const baseline = readBaseline(config.stateDir);
      const revision = gitRevision(config.root);
      const changes = detectChanges({
        root: config.root,
        sourceDir: config.sourceDir,
        extensions: config.sourceExtensions,
        baseline,
        maxFiles: config.maxFiles
      });
      const modules = describeModules(changes, baseline);
      const records = modules.flatMap((module) => module.changes);
      log.record("scan_changes", "scan_changes", {
        added: changes.added.length,
        modified: changes.modified.length,
        removed: changes.removed.length,
        truncated: changes.truncated,
        changes: records.length,
        ...(revision === undefined ? {} : { commit: revision.commit, branch: revision.branch })
      });
      return {
        added: changes.added,
        modified: changes.modified,
        removed: changes.removed,
        truncated: changes.truncated,
        changeCount: records.length,
        changedNames: changedNames(records),
        fingerprints: Object.fromEntries(Object.values(changes.files).map((file) => [file.path, file.digest])),
        summaries: Object.fromEntries(modules.map((module) => [module.path, storedSummary(module)])),
        revision: revision ?? null,
        brief: docBrief(config, { modules, changes, revision })
      };
    }
  });

  const applyDocUpdates = tool({
    name: "apply_doc_updates",
    description: "Write the documentation pages the doc-keeper decided on, inside the docs directory.",
    inputSchema: { brief: "string" },
    execute: async ({ brief }) => {
      await interruptIfAsked("apply_doc_updates", config);
      const answer = parseAgentJson(brief, "doc-keeper");
      const outcome = writeDocumentation({
        docsDir: config.docsDir,
        brief: answer,
        context: { at: context.at, commit: context.commit },
        apply: config.apply
      });
      log.record("apply_doc_updates", "apply_doc_updates", {
        pages: outcome.written.length,
        refused: outcome.refused.length,
        applied: config.apply
      });
      return {
        summary: String(answer.summary ?? ""),
        apiChanges: Array.isArray(answer.apiChanges) ? answer.apiChanges : [],
        written: outcome.written,
        refused: outcome.refused
      };
    }
  });

  const findAffectedTests = tool({
    name: "find_affected_tests",
    description: "Find the unit test files that mention the names a change touched.",
    inputSchema: { names: ["string"], apiChanges: [{ type: "object" }] },
    execute: async ({ names, apiChanges }) => {
      await interruptIfAsked("find_affected_tests", config);
      const tests = collectSourceFiles(config.testDir, config.sourceExtensions)
        .map((absolute) => ({ path: repoPath(config.root, absolute), text: readFileSync(absolute, "utf8") }))
        .filter((test) => names.some((name) => mentions(test.text, name)))
        .slice(0, config.maxFiles)
        .map((test) => ({ path: test.path, text: test.text.slice(0, config.maxFileBytes) }));
      log.record("find_affected_tests", "find_affected_tests", {
        names: names.length,
        tests: tests.map((test) => test.path)
      });
      return {
        tests: tests.map((test) => test.path),
        brief: JSON.stringify({ testDir: repoPath(config.root, config.testDir), apiChanges, tests })
      };
    }
  });

  const applyTestUpdatesTool = tool({
    name: "apply_test_updates",
    description: "Apply the unit test edits the test-mender decided on, inside the test directory.",
    inputSchema: { brief: "string" },
    execute: async ({ brief }) => {
      await interruptIfAsked("apply_test_updates", config);
      const answer = parseAgentJson(brief, "test-mender");
      const outcome = applyTestUpdates({
        testDir: config.testDir,
        root: config.root,
        brief: answer,
        backupDir: context.backupDir,
        readFile: (target) => readFileSync(target, "utf8"),
        apply: config.apply
      });
      log.record("apply_test_updates", "apply_test_updates", {
        applied: outcome.applied.length,
        created: outcome.created.length,
        rejected: outcome.rejected.length,
        unresolved: outcome.unresolved.length,
        write: config.apply
      });
      return { summary: String(answer.summary ?? ""), ...outcome, backupDir: outcome.backupDir ?? null };
    }
  });

  const commitBaseline = tool({
    name: "commit_baseline",
    description: "Record the files this run caught up with, so the next run only sees what arrives after it.",
    inputSchema: { scan: { type: "object" } },
    execute: async ({ scan }) => {
      await interruptIfAsked("commit_baseline", config);
      const baseline = readBaseline(config.stateDir);
      const removed = scan.removed ?? [];
      const files = nextFingerprints(baseline, { removed, fingerprints: scan.fingerprints });
      const symbols = nextSymbols(baseline, { removed, summaries: scan.summaries });
      const next = {
        savedAt: new Date().toISOString(),
        runs: (baseline.runs ?? 0) + 1,
        revision: scan.revision ?? null,
        files,
        symbols
      };
      // A pass that wrote nothing has caught up with nothing: leaving the baseline alone keeps the
      // same changes pending, so a later pass with writing on still documents and mends them.
      const saved = config.apply ? writeBaseline(config.stateDir, next) : next;
      log.record("commit_baseline", "commit_baseline", {
        files: Object.keys(files).length,
        runs: saved.runs,
        written: config.apply
      });
      return { files: Object.keys(files).length, runs: saved.runs, savedAt: saved.savedAt, written: config.apply };
    }
  });

  return [scanChanges, applyDocUpdates, findAffectedTests, applyTestUpdatesTool, commitBaseline];
}
