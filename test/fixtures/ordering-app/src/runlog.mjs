/**
 * The step log this service writes, and nothing more.
 *
 * One folder per run, named for the instant it started, holding `steps.jsonl` for a tool and
 * `run.log` for a person — the format the night shift's watcher reads. It is deliberately written
 * here rather than imported from the agents: a watched application should not depend on the code
 * watching it, and what the two share is a file format, not a library.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A compact UTC stamp (`20261221T143005Z`) that sorts the run folders by start time. */
export const runStamp = (at = new Date()) => at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

/** One entry's data, as the `key=value` pairs a person reads at the end of its line. */
const detail = (data) =>
  Object.entries(data ?? {})
    .map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value) : value}`)
    .join(" ");

/**
 * Open a run log.
 *
 * @param runsDir the folder the run folders live in.
 * @param options `runId` names this run, and `at` fixes the instant its folder is named for.
 * @returns `{ dir, record }` — the folder, and a function appending one entry to both files.
 */
export function openRunLog(runsDir, { runId = "run", at = new Date() } = {}) {
  const name = `${runStamp(at)}__${runId}`;
  const dir = join(runsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(runsDir, "last-run.json"), `${JSON.stringify({ dir: name, runId })}\n`);

  return {
    dir,
    record(kind, step, data) {
      const entry = {
        at: new Date().toISOString(),
        kind,
        ...(step === undefined ? {} : { step }),
        ...(data === undefined ? {} : { data })
      };
      appendFileSync(join(dir, "steps.jsonl"), `${JSON.stringify(entry)}\n`);
      appendFileSync(join(dir, "run.log"), `[${entry.at}] ${[kind, step, detail(data)].filter(Boolean).join(" ")}\n`);
      return entry;
    }
  };
}
