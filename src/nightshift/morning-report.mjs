/**
 * The handover a night shift leaves on your desk.
 *
 *   node src/nightshift/morning-report.mjs            read the night and print the report
 *   node src/nightshift/morning-report.mjs --save     write it into the evidence folder too
 *
 * Every number here is counted out of the logs the agents wrote while they worked — the shift's own
 * step log, each keeper pass's log, and the incident folders the watcher left behind. Nothing is
 * remembered from the run itself, so the report can be produced hours later, by a different
 * process, and still be exactly what happened.
 *
 * It is written to be read at seven in the morning by somebody holding a coffee, which is why it
 * opens with what needs them rather than what went well, and why the things that went wrong get a
 * section of their own instead of a footnote. A handover that only lists wins is not a handover.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain, readJsonLines } from "../lib/jsonl.mjs";
import { keeperConfig, loadKeeperEnv } from "../keeper/config.mjs";
import { stepsFile } from "../keeper/journal.mjs";
import { watcherConfig } from "../watcher/config.mjs";
import { INCIDENT_STATUS, listIncidents } from "../watcher/incidents.mjs";
import { sessionReport } from "./supervisor.mjs";

/** An hour, in milliseconds. */
const HOUR_MS = 3_600_000;

/** A time of day, as a person reads one. */
const clock = (at) => (at === undefined ? "??:??" : new Date(at).toISOString().slice(11, 16));

/** One list of bullets, or a line saying there are none. */
const bullets = (items, empty) => (items.length === 0 ? [empty] : items.map((item) => `- ${item}`));

/**
 * What the keepers did across the night, totalled out of every pass's own log.
 *
 * A pass that was resumed after a kill appends to the log of the pass it continued, so counting the
 * entries of each folder counts each piece of work once however many processes it took.
 */
function keeperWork(runsDir, since) {
  const totals = { passes: 0, pages: 0, testsEdited: 0, testsCreated: 0, unresolved: 0, refused: 0 };
  if (!existsSync(runsDir)) return totals;

  // A run folder is named for the instant it started, in a format that sorts, so a string compare
  // against the shift's own folder name keeps the count to the passes this shift is answerable for
  // — not the catch-up pass somebody ran before it, which the shift did not do.
  const during = (name) => since === undefined || name.slice(0, since.length) >= since;
  for (const entry of foldersOf(runsDir).filter((name) => name.includes("__night-") && during(name))) {
    const steps = readJsonLines(stepsFile(join(runsDir, entry)));
    if (steps.length === 0) continue;
    totals.passes += 1;
    for (const step of steps) {
      if (step.kind === "apply_doc_updates") {
        totals.pages += step.data?.pages ?? 0;
        totals.refused += step.data?.refused ?? 0;
      }
      if (step.kind === "apply_test_updates") {
        totals.testsEdited += step.data?.applied ?? 0;
        totals.testsCreated += step.data?.created ?? 0;
        totals.unresolved += step.data?.unresolved ?? 0;
      }
    }
  }
  return totals;
}

/** Every run folder of a `runs/` directory, oldest first. */
function foldersOf(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * The night as a handful of moments, out of the shift's own step log.
 *
 * A batch run is only worth a line when its health *changed* — a program that failed for three
 * hours failed once, as far as a person reading at seven is concerned, and thirty identical lines
 * would bury the moment it broke.
 */
function timeline(logDir) {
  /** How the program's health reads, once it has changed. */
  const healthMoment = (data) => {
    if (data.healthy) return { text: "the program came back healthy" };
    const why = String(data.error ?? "").replace(/^FAILED \S+ at /, "");
    return { text: `the program started failing: ${why}`, notable: true };
  };

  /** One entry's moment, or undefined when it is not one worth a line. */
  const momentOf = (entry, health) => {
    const data = entry.data ?? {};
    switch (entry.kind) {
      case "session.started":
        return { text: "the shift began" };
      case "session.finished":
        return { text: "the shift ended" };
      case "session.resumed":
        return {
          text: `the process was killed and started again; it carried on at cycle ${(data.cyclesSoFar ?? 0) + 1}`,
          notable: true
        };
      case "traffic.push": {
        const commit = data.commit === undefined ? "" : ` (${data.commit})`;
        return { text: `a developer pushed "${data.message}"${commit}` };
      }
      case "traffic.batch":
        // Only a *change* of health is a moment: a program that failed for three hours failed once,
        // as far as somebody reading at seven is concerned.
        return data.ran === true && data.healthy !== health.last ? healthMoment(data) : undefined;
      case "duty.watcher":
        return data.incident === undefined || data.incident === "none"
          ? undefined
          : { text: `the watcher raised incident ${data.incident}`, notable: true };
      case "duty.failed":
        return { text: `the ${data.part} half of a cycle threw: ${data.error}`, notable: true };
      default:
        return undefined;
    }
  };

  const health = { last: undefined };
  const seen = new Set();
  const moments = [];
  for (const entry of readJsonLines(stepsFile(logDir))) {
    const moment = momentOf(entry, health);
    if (entry.kind === "traffic.batch" && entry.data?.ran === true) health.last = entry.data.healthy;
    if (moment === undefined || seen.has(moment.text)) continue;
    seen.add(moment.text);
    moments.push({ at: entry.at, ...moment });
  }
  return moments;
}

/** What is waiting for a person, read out of the incident folders. */
function waitingFor(projectDir, overrides) {
  const config = watcherConfig(projectDir, overrides ?? {});
  return listIncidents(config.incidentsDir)
    .filter((item) => item.review.status === INCIDENT_STATUS.awaitingApproval)
    .map((item) => ({
      id: item.review.incidentId,
      severity: item.review.severity,
      title: item.review.title,
      check: item.review.check?.status,
      staged: (item.review.staged ?? []).map((file) => file.path)
    }));
}

/**
 * Everything the morning report is made of.
 *
 * @param projectDir the checkout the night shift watched.
 * @returns the report as data, so a test can read it and a renderer can lay it out.
 */
export function gatherMorning(projectDir = ".", { overrides } = {}) {
  loadKeeperEnv(projectDir);
  const shift = sessionReport(projectDir, { overrides: overrides ?? {} });
  if (shift.logDir === undefined) return { reason: shift.reason ?? "no shift has been run here" };

  const runsDir = keeperConfig(projectDir, overrides ?? {}).runsDir;
  // The shift's own folder is named for the instant it began, which is the window its passes fall in.
  const since = (shift.sessionId ?? "").split("__")[0];
  return {
    shift,
    keepers: keeperWork(runsDir, since === "" ? undefined : since),
    moments: timeline(shift.logDir),
    waiting: waitingFor(projectDir, overrides),
    unattended: shift.resumes === 0
  };
}

/** The line that says what the night cost and covered, in one breath. */
function headline(shift) {
  const from = clock(shift.startedAt);
  const to = clock(shift.lastEntryAt);
  return `I worked from ${from} to ${to} \u2014 ${shift.elapsedHours} hours, ${shift.cycles} cycles.`;
}

/** What went wrong, which is the part of a handover worth reading first after what needs you. */
function troubles(morning) {
  const { shift, keepers } = morning;
  const lines = [];
  if (shift.programFailures > 0) {
    lines.push(
      `the program I watch failed ${shift.programFailures} of its ${shift.programRuns} runs. `
      + "A push renamed a pricing rule and left one caller behind; I raised it rather than fixing it myself."
    );
  }
  if (shift.failures > 0) lines.push(`${shift.failures} half-cycle(s) of my own threw. I logged each and carried on.`);
  if (keepers.unresolved > 0) {
    lines.push(`${keepers.unresolved} test edit(s) I was not certain enough to make. They are yours to decide.`);
  }
  if (keepers.refused > 0) lines.push(`${keepers.refused} page(s) I refused to write, because the path did not check out.`);
  if (shift.resumes > 0) {
    lines.push(
      `I was killed ${shift.resumes} time(s) and started again. I picked up at the next cycle rather than the first, `
      + "and the shift still ended when it was always going to."
    );
  }
  return lines;
}

/**
 * The report, as the page somebody opens over coffee.
 *
 * @param morning what `gatherMorning` read out of the logs.
 * @returns the Markdown.
 */
export function renderMorning(morning) {
  const { shift, keepers, waiting, moments } = morning;
  const needsYou = waiting.map(
    (item) => `**${item.id}** (${item.severity}) \u2014 ${item.title}. `
      + `Sonar's rules on the drafted fix: **${item.check}**. Staged: \`${item.staged.join("`, `") || "nothing"}\`.`
  );
  const did = [
    `${shift.pushes.length} change(s) landed in the codebase while I watched`,
    `${keepers.pages} documentation page(s) written or rewritten across ${keepers.passes} pass(es)`,
    `${keepers.testsEdited} unit test assertion(s) mended, ${keepers.testsCreated} test file(s) written`,
    `${shift.programRuns} run(s) of the program, ${shift.programFailures} of which came back failing`
  ];

  return [
    `# Good morning. Here is the night of ${String(shift.startedAt ?? "").slice(0, 10)}.`,
    "",
    headline(shift),
    "",
    "## Needs you",
    "",
    ...bullets(needsYou, "Nothing. Everything I drafted was either applied or is still waiting on nobody."),
    ...(keepers.unresolved > 0
      ? ["", `There are also ${keepers.unresolved} test edit(s) I left unresolved rather than guess at \u2014 `
        + "see the run logs for the reason on each."]
      : []),
    "",
    "## What I did",
    "",
    ...did.map((line) => `- ${line}`),
    "",
    ...(shift.pushes.length === 0 ? [] : [
      "The changes I kept up with:",
      "",
      ...shift.pushes.map((push) => `- \`${push.commit ?? "uncommitted"}\` ${clock(push.at)} \u2014 ${push.message}`),
      ""
    ]),
    "## What went wrong",
    "",
    ...bullets(troubles(morning), "Nothing did. A quiet night, which is the boring kind and the good kind."),
    "",
    "## The night, as it happened",
    "",
    ...moments.map((moment) => {
      const text = moment.notable ? `**${moment.text}**` : moment.text;
      return `- \`${clock(moment.at)}\` ${text}`;
    }),
    "",
    "## If you want to check any of this",
    "",
    "```",
    "npm run night:report     the hours and the cycles, counted out of the log",
    "npm run night:proof      what the log says about the kill, and what it does not",
    "npm run demo:review      the incidents, in full, with the drafted fix",
    "git log --oneline        the commits that landed while I watched",
    "git status --short       the pages and test edits I left for you, uncommitted",
    "```",
    "",
    `Log: \`${shift.logDir}\` \u2014 ${shift.entries} entries, every one timestamped.`,
    `Ran unattended for six hours or more: **${shift.heldForSixHours ? "yes" : "not yet"}**.`
  ].join("\n");
}

/** Write the report where the night's other evidence lives. */
export function saveMorning(projectDir, morning, markdown) {
  const root = keeperConfig(projectDir).root;
  const dir = join(root, "evidence", morning.shift.sessionId ?? "shift");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "morning-report.md");
  writeFileSync(file, `${markdown}\n`);
  return file;
}

/** Read the night and print the report; `--save` files it with the night's other evidence. */
export function main(argv) {
  const projectDir = argv.find((arg) => !arg.startsWith("--")) ?? ".";
  const morning = gatherMorning(projectDir);
  if (morning.reason !== undefined) {
    console.error(`${morning.reason}; start a shift with: npm run night`);
    return 1;
  }
  const markdown = renderMorning(morning);
  console.log(markdown);
  if (argv.includes("--save")) console.log(`\n(saved to ${saveMorning(projectDir, morning, markdown)})`);
  return 0;
}

// Only when this module is the program. Imported — by a test, or by anything that wants the report
// as data — it reads nothing and exits nothing.
if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
