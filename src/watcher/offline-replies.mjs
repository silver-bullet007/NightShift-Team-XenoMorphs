/**
 * The keyless stand-in for the two watcher agents.
 *
 * With no model named in `OMEGA_LIVE_MODEL` the pipeline still has to answer both contracts, so this
 * module writes them from the evidence itself. The note it produces is the night's failures laid out
 * and classified; the fix it drafts is the one artefact a program can write honestly without
 * understanding the code — a reproduction, one `todo` per recorded failure, with every judgement
 * call listed as unresolved instead of guessed at.
 *
 * That is deliberately modest. Name a real model and the same two prompts go to it, and it drafts
 * the repair this cannot; either way the draft is staged, checked against Sonar's rules and left for
 * a person, so the keyless path is the same workflow with a smaller brain.
 */
import { jsonSlice } from "../lib/json-text.mjs";
import { FIX_TASK, NOTE_TASK } from "./agents.mjs";

/** How a failure's kind maps to how bad the night was. */
const SEVERITY_BY_KIND = Object.freeze({
  "workflow.failed": "high",
  "run.finished": "high",
  "workflow.step.failed": "medium",
  "log.line": "medium"
});

/** What each kind of failure means, in one line. */
const MEANING = Object.freeze({
  "workflow.failed": "the whole pass stopped here and kept nothing",
  "run.finished": "the pass ended in failure",
  "workflow.step.failed": "this step threw; a checkpointed pass resumes from it, a batch run records it and goes on",
  "log.line": "an application log reported a failure outside the agents' own steps"
});

/** The worst severity of a set of signals. */
function severityOf(signals) {
  const ranked = ["low", "medium", "high"];
  return signals
    .map((signal) => SEVERITY_BY_KIND[signal.kind] ?? "low")
    .reduce((worst, next) => (ranked.indexOf(next) > ranked.indexOf(worst) ? next : worst), "low");
}

/** The note the analyst would have written, from the signals alone. */
export function offlineIncidentNote(brief) {
  const signals = brief.signals ?? [];
  const steps = [...new Set(signals.map((signal) => signal.step))];
  const suspects = [...new Set(signals.flatMap((signal) => signal.candidates ?? []))];
  return {
    title:
      signals.length === 0
        ? "No failure in the night's logs"
        : `${steps.join(", ")} failed overnight (${signals.length} signal(s))`,
    summary:
      signals.length === 0
        ? "The watcher read the night's logs and found no failure to report."
        : `The night recorded ${signals.length} failure(s) across ${steps.length} step(s). `
          + `The newest is \`${signals[0].step}\`: ${signals[0].message} `
          + `Read it in ${signals[0].source}.`,
    severity: severityOf(signals),
    findings: signals.map((signal) => ({
      signalId: signal.id,
      step: signal.step,
      whatHappened: signal.message,
      likelyCause: MEANING[signal.kind] ?? "an unclassified failure; read the log line itself"
    })),
    suspects,
    nextSteps: [
      ...(suspects.length === 0
        ? ["The evidence names no source file; read the run folder named in each finding."]
        : [`Read ${suspects.join(", ")} against the failing step.`]),
      "Check the keepers' schedule status for the watched checkout, in case a pass is still pending.",
      "The drafted fix below is a reproduction, not a repair: a keyless run cannot write the repair."
    ]
  };
}

/** `text` with anything that would close a block comment removed. */
const commentSafe = (text) => String(text ?? "").replaceAll("*/", "* /").replaceAll(/\s+/g, " ").trim();

/** The reproduction the keyless drafter stages: one `todo` per recorded failure. */
export function reproductionTest({ incidentId, note }) {
  const findings = note.findings ?? [];
  const todo = (text) => `  it.todo(${JSON.stringify(text)});`;
  const cases =
    findings.length === 0
      ? [todo("no failure was recorded for this incident")]
      : findings.map((finding) => todo(`${finding.step}: ${finding.whatHappened}`));
  const title = `incident ${incidentId}: ${commentSafe(note.title)}`;
  return [
    "/**",
    ` * Reproduction for incident ${incidentId}: ${commentSafe(note.title)}.`,
    " *",
    " * Drafted by the fix-drafter agent from the night's logs, and applied only after somebody",
    " * approved it. Nothing here is a repair: each case below is one failure the analyst recorded, so",
    " * the suite keeps naming the gap until the assertion that pins it is written.",
    " */",
    'import { describe, it } from "node:test";',
    "",
    `describe(${JSON.stringify(title)}, () => {`,
    ...cases,
    "});",
    ""
  ].join("\n");
}

/** The draft the fix-drafter would have written, from the note alone. */
export function offlineFixDraft(brief) {
  const note = brief.note ?? {};
  const incidentId = brief.incidentId ?? "unknown";
  const testDir = brief.testDir ?? "test";
  const suspects = note.suspects ?? [];
  return {
    summary: `Reproduction for incident ${incidentId}; no repair was drafted.`,
    confidence: "low",
    rationale:
      "This run had no model to reason with, so it staged the failures as a reproduction instead of "
      + "guessing at a repair. Approving it adds the reproduction; the repair is still yours to write, "
      + "or rerun the watcher with OMEGA_LIVE_MODEL set.",
    edits: [],
    newFiles: [
      {
        path: `${testDir}/incidents/${incidentId}.test.mjs`,
        contents: reproductionTest({ incidentId, note }),
        reason: "pins every failure the night recorded until somebody asserts the fixed behaviour"
      }
    ],
    unresolved: suspects.map((path) => ({
      path,
      reason: "named as a suspect by the note; a keyless run cannot decide what to change in it"
    }))
  };
}

/** The watcher reply for a prompt, or undefined when the prompt is not a watcher prompt. */
export function offlineWatcherReply(text) {
  const task = /task=(\w+)/.exec(text)?.[1];
  if (task !== NOTE_TASK && task !== FIX_TASK) return undefined;
  const slice = jsonSlice(text);
  const brief = slice === undefined ? {} : JSON.parse(slice);
  const answer = task === NOTE_TASK ? offlineIncidentNote(brief) : offlineFixDraft(brief);
  return JSON.stringify(answer);
}
