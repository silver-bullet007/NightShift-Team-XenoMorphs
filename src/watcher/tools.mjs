/**
 * The incident watcher's tools: everything that reads a log or writes a proposal.
 *
 * The agents decide; these steps act. Each one records what it did in the run log, so the folder
 * under `runs/` accounts for the whole pass even where no model was involved, and each one is a
 * separate superstep, so a checkpoint lands between every pair of them.
 *
 * Note the asymmetry with the keepers: those tools write to the repository, these ones do not. The
 * only thing this pipeline writes outside `runs/` is an incident folder — a note, a staged draft and
 * a verdict — and `commit_seen`, which records that the failures were triaged. Changing the
 * repository takes a person running `watcher:approve`.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { tool } from "@future-agi/omega-core";
import { parseAgentJson } from "../lib/json-text.mjs";
import { collectSourceFiles } from "../keeper/changes.mjs";
import { displayPath } from "../keeper/paths.mjs";
import {
  INCIDENT_STATUS,
  PROPOSED_DIR,
  fixTarget,
  incidentDir,
  stageProposal,
  writeIncidentNote,
  writeReview
} from "./incidents.mjs";
import { collectSignals, nextSeen, readSeen, writeSeen } from "./signals.mjs";
import { checkDraft } from "./sonar-check.mjs";

/** The tool names the watcher's registry holds, in pipeline order. */
export const WATCHER_TOOL_NAMES = Object.freeze([
  "scan_logs",
  "write_incident_note",
  "stage_fix",
  "check_fix",
  "await_approval",
  "commit_seen"
]);

/** The most source files one signal names as suspects. */
const MAX_CANDIDATES = 5;

/** A whole-word matcher for a step or symbol name. */
const mentions = (text, name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text);

/**
 * Interrupt this step when the configuration names it: `failAt` throws, so the pass fails there and
 * leaves a checkpoint to continue from, and `hangAt` never returns, so a process can be killed in
 * the middle of it. Both exist so a recovery can be exercised on a real pass.
 */
async function interruptIfAsked(name, config) {
  if (config.failAt === name) throw new Error(`WATCHER_FAIL_AT=${name}: deliberate failure`);
  if (config.hangAt === name) await new Promise(() => setInterval(() => {}, 1_000));
}

/** The source files that mention a failing step by name, which is where a reader would start. */
function candidatesFor(config, step) {
  if (step === undefined || step === "application" || step === "unknown") return [];
  return collectSourceFiles(config.sourceDir, config.sourceExtensions)
    .filter((absolute) => mentions(readFileSync(absolute, "utf8"), step))
    .slice(0, MAX_CANDIDATES)
    .map((absolute) => displayPath(config.root, absolute));
}

/** The suspect files the drafter is shown, with their current source. */
function suspectSources(config, suspects) {
  const found = [];
  for (const path of suspects.slice(0, config.maxFiles)) {
    const target = fixTarget(config.root, path);
    if (target === undefined || !existsSync(target)) continue;
    found.push({ path, text: readFileSync(target, "utf8").slice(0, config.maxLogBytes) });
  }
  return found;
}

/**
 * Build the watcher tools.
 *
 * @param config the resolved watcher configuration.
 * @param options `log` is the run log every tool records to, and `context` carries the pass's
 *   timestamp and commit into the note and the verdict.
 * @returns the tool definitions, ready for `ToolRegistry.register`.
 */
export function createWatcherTools(config, { log, context }) {
  const scanLogs = tool({
    name: "scan_logs",
    description: "Find the failures in the night's logs that have not been triaged yet.",
    execute: async () => {
      await interruptIfAsked("scan_logs", config);
      const found = collectSignals(config);
      const signals = found.signals.map((signal) => ({ ...signal, candidates: candidatesFor(config, signal.step) }));
      log.record("scan_logs", "scan_logs", {
        signals: signals.length,
        truncated: found.truncated,
        sources: found.sources.length,
        steps: [...new Set(signals.map((signal) => signal.step))]
      });
      return {
        count: signals.length,
        truncated: found.truncated,
        ids: signals.map((signal) => signal.id),
        signals,
        brief: JSON.stringify({
          runsDir: displayPath(config.root, config.runsDir),
          sources: found.sources,
          signals
        })
      };
    }
  });

  const writeNote = tool({
    name: "write_incident_note",
    description: "Write the analyst's note into a new incident folder, and brief the fix drafter.",
    inputSchema: { note: "string", signals: [{ type: "object" }] },
    execute: async ({ note, signals }) => {
      await interruptIfAsked("write_incident_note", config);
      const answer = parseAgentJson(note, "incident-analyst");
      const stamp = basename(log.dir).split("__")[0];
      const id = signals[0]?.id ?? "quiet";
      const dir = incidentDir(config.incidentsDir, { stamp, id });
      const incident = { id: basename(dir), dir, stamp, signalIds: signals.map((signal) => signal.id) };
      const page = writeIncidentNote({ dir, note: answer, context, apply: config.apply });
      log.record("write_incident_note", "write_note", {
        incident: incident.id,
        severity: answer.severity,
        findings: (answer.findings ?? []).length,
        suspects: (answer.suspects ?? []).length,
        written: page.applied
      });
      return {
        incident,
        note: answer,
        brief: JSON.stringify({
          incidentId: incident.id,
          testDir: displayPath(config.root, config.testDir),
          note: answer,
          files: suspectSources(config, answer.suspects ?? [])
        })
      };
    }
  });

  const stageFix = tool({
    name: "stage_fix",
    description: "Stage the drafted fix under the incident's proposed/ folder, without touching the repository.",
    inputSchema: { draft: "string", incident: { type: "object" } },
    execute: async ({ draft, incident }) => {
      await interruptIfAsked("stage_fix", config);
      const answer = parseAgentJson(draft, "fix-drafter");
      const outcome = stageProposal({ dir: incident.dir, root: config.root, draft: answer, apply: config.apply });
      log.record("stage_fix", "stage_fix", {
        incident: incident.id,
        staged: outcome.staged.length,
        refused: outcome.refused.length,
        unresolved: outcome.unresolved.length,
        confidence: answer.confidence ?? "unknown",
        written: config.apply
      });
      return {
        summary: String(answer.summary ?? ""),
        confidence: String(answer.confidence ?? "unknown"),
        rationale: String(answer.rationale ?? ""),
        staged: outcome.staged.map(({ text, target, ...rest }) => rest),
        // The drafted text travels with the step's output so the check does not depend on the files
        // having been written: a dry run is checked exactly as a real pass is.
        drafts: outcome.staged.map((file) => ({ path: file.path, target: file.target, text: file.text })),
        refused: outcome.refused,
        unresolved: outcome.unresolved
      };
    }
  });

  const checkFix = tool({
    name: "check_fix",
    description: "Run Sonar's JavaScript rules over the staged draft, as the files it would become.",
    inputSchema: { incident: { type: "object" }, drafts: [{ type: "object" }] },
    execute: async ({ incident, drafts }) => {
      await interruptIfAsked("check_fix", config);
      const result = await checkDraft({ root: config.root, files: drafts });
      log.record("check_fix", "check_fix", {
        incident: incident.id,
        status: result.status,
        errors: result.errors,
        warnings: result.warnings,
        ...(result.reason === undefined ? {} : { reason: result.reason })
      });
      return result;
    }
  });

  const awaitApproval = tool({
    name: "await_approval",
    description: "Write the verdict and leave the incident for a person to approve in the morning.",
    inputSchema: {
      incident: { type: "object" },
      note: { type: "object" },
      draft: { type: "object" },
      check: { type: "object" }
    },
    execute: async ({ incident, note, draft, check }) => {
      await interruptIfAsked("await_approval", config);
      const review = {
        incidentId: incident.id,
        at: context.at,
        commit: context.commit ?? null,
        status: INCIDENT_STATUS.awaitingApproval,
        title: note.title,
        severity: note.severity,
        summary: draft.summary,
        confidence: draft.confidence,
        rationale: draft.rationale,
        signalIds: incident.signalIds,
        staged: draft.staged,
        refused: draft.refused,
        unresolved: draft.unresolved,
        check
      };
      writeReview({ dir: incident.dir, review, apply: config.apply });
      log.record("await_approval", "await_approval", {
        incident: incident.id,
        status: review.status,
        check: check.status,
        staged: (draft.staged ?? []).length,
        proposedIn: `${incident.id}/${PROPOSED_DIR}`,
        written: config.apply
      });
      return {
        incidentId: incident.id,
        dir: displayPath(config.root, incident.dir),
        status: review.status,
        severity: note.severity,
        check: check.status,
        staged: (draft.staged ?? []).map((file) => file.path),
        written: config.apply
      };
    }
  });

  const commitSeen = tool({
    name: "commit_seen",
    description: "Record the failures this pass triaged, so the next pass only reports new ones.",
    inputSchema: { ids: ["string"] },
    execute: async ({ ids }) => {
      await interruptIfAsked("commit_seen", config);
      const seen = readSeen(config.stateDir);
      const next = nextSeen(seen, ids);
      // A pass that wrote nothing triaged nothing: leaving the record alone keeps the same failures
      // pending, so a later pass with writing on still raises them.
      const saved = config.apply ? writeSeen(config.stateDir, next) : next;
      log.record("commit_seen", "commit_seen", {
        triaged: ids.length,
        known: saved.ids.length,
        passes: saved.passes,
        written: config.apply
      });
      return { triaged: ids.length, known: saved.ids.length, passes: saved.passes, written: config.apply };
    }
  });

  return [scanLogs, writeNote, stageFix, checkFix, awaitApproval, commitSeen];
}
