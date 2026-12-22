/**
 * Taking the night's log out of `runs/` and into something you can hand to somebody.
 *
 * A shift writes its log to `runs/<session>/`, which `.gitignore` excludes — along with every
 * `*.log` file anywhere — because one host's run log is evidence, not source. That is the right
 * default right up until the morning you need to *show* the night: a reviewer reading the repository
 * on GitHub cannot see a folder that was never pushed.
 *
 * So this copies one shift's log into `evidence/<session>/`, which is tracked:
 *
 *   report.md     the hours, the cycles, the resumes, and the whole human-readable log inline
 *   steps.jsonl   the machine-readable timeline, verbatim, so nobody has to trust the summary
 *
 * Nothing is rewritten on the way: the summary is counted out of `steps.jsonl`, and the log is
 * copied character for character. The point of the export is that the claim and the evidence for it
 * travel together.
 */
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRunLogLines, stepsFile } from "../keeper/journal.mjs";
import { keeperConfig } from "../keeper/config.mjs";
import { sessionReport } from "./supervisor.mjs";

/** Where an exported shift lands, relative to the repository root. */
export const EVIDENCE_DIR = "evidence";

/** The lines of the human-readable log that a report quotes in full. */
const MAX_LOG_LINES = 2_000;

/** One fact of the summary table. */
const row = (name, value) => `| ${name} | ${value} |`;

/** `true`/`false` as something a reader does not have to interpret. */
const yesNo = (value) => (value ? "yes" : "no");

/** The report, as the Markdown somebody opens on GitHub. */
export function renderEvidence(report, logLines) {
  const quoted = logLines.slice(0, MAX_LOG_LINES);
  const dropped = logLines.length - quoted.length;
  return [
    `# Shift ${report.sessionId ?? "(unnamed)"}`,
    "",
    "One unattended run of the NightShift team, exported from the log it wrote while it ran.",
    "Every number below is counted out of `steps.jsonl` in this folder, which is a verbatim copy of",
    "the log — not a summary anybody typed.",
    "",
    "| | |",
    "| --- | --- |",
    row("started", report.startedAt ?? "unknown"),
    row("last entry", report.lastEntryAt ?? "unknown"),
    row("scheduled to end", report.endsAt ?? "unknown"),
    row("finished", report.finishedAt ?? "the shift was still open when this was exported"),
    row("**hours held**", `**${report.elapsedHours}**`),
    row("ran for six hours or more", `**${yesNo(report.heldForSixHours)}**`),
    row("duty cycles", report.cycles),
    row("resumes after a kill", report.resumes),
    row("failed half-cycles", report.failures),
    row("commits the shift made", (report.pushes ?? []).length),
    row("program runs", `${report.programRuns ?? 0} (${report.programFailures ?? 0} came back failing)`),
    row("incidents raised", report.incidents.length === 0 ? "none" : report.incidents.join(", ")),
    row("log entries", report.entries),
    "",
    "## What a duty cycle is",
    "",
    "Each cycle ticks the keepers' overnight schedule — documenting and mending whatever the day",
    "pushed — and then runs the incident watcher over the logs that tick just wrote. A cycle that",
    "throws is recorded as `duty.failed` and the shift carries on; the failing pass keeps its own",
    "checkpoint, so the next cycle continues it from the step it died in.",
    "",
    "A `session.resumed` line below is a process that was killed and started again: it rejoined this",
    "same shift, with the same end time and this same log folder.",
    "",
    ...((report.pushes ?? []).length === 0
      ? []
      : [
        "## The commits it made while it ran",
        "",
        ...report.pushes.map(
          (push) => `- \`${push.commit ?? "uncommitted"}\` ${push.at} — ${push.message}`
        ),
        "",
        "Each one is a real commit to the watched checkout, applied by the shift itself. The keeper half",
        "of the next cycle documents it; where it broke the program, the watcher half raises that.",
        ""
      ]),
    "## The shift, as it was logged",
    "",
    "```",
    ...quoted,
    ...(dropped > 0 ? [`… ${dropped} further line(s); the whole timeline is in steps.jsonl.`] : []),
    "```"
  ].join("\n");
}

/**
 * Export one shift's log into the tracked `evidence/` folder.
 *
 * @param projectDir the checkout the shift ran against.
 * @param options `dir` exports a specific run folder instead of the newest session's, and `outDir`
 *   pins where the export lands (a test does; the CLI does not).
 * @returns `{ sessionId, outDir, report, files }`, or `{ reason }` when there is no shift to export.
 */
export function exportShiftEvidence(projectDir = ".", { dir, outDir, overrides = {} } = {}) {
  const report = sessionReport(projectDir, { overrides, dir });
  if (report.logDir === undefined) return { reason: report.reason ?? "no shift has been started here" };

  const steps = stepsFile(report.logDir);
  if (!existsSync(steps)) return { reason: `${report.logDir} holds no steps.jsonl to export` };

  const root = keeperConfig(projectDir, overrides).root;
  const name = report.sessionId ?? "shift";
  const target = outDir ?? join(root, EVIDENCE_DIR, name);
  mkdirSync(target, { recursive: true });

  writeFileSync(join(target, "report.md"), `${renderEvidence(report, readRunLogLines(report.logDir))}\n`);
  copyFileSync(steps, join(target, "steps.jsonl"));

  return {
    sessionId: report.sessionId,
    outDir: target,
    report,
    files: ["report.md", "steps.jsonl"]
  };
}
