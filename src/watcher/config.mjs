/**
 * Where the incident watcher reads its evidence, and where it leaves its proposals.
 *
 * The watcher shares the keepers' idea of a target checkout — one `KEEPER_TARGET_DIR` points the
 * whole night shift at one repository — and adds the two directories that are its own: the `runs/`
 * folder it reads the night's logs out of, and the `incidents/` folder it writes a note and a drafted
 * fix into for somebody to approve in the morning.
 *
 * Nothing here lets the watcher change the repository. It proposes; `approve.mjs` applies.
 */
import { join, resolve } from "node:path";
import { keeperConfig } from "../keeper/config.mjs";

/** The default directory names and limits, so a test can reuse them instead of repeating strings. */
export const WATCHER_DEFAULTS = Object.freeze({
  incidentsDir: "incidents",
  stateDir: join(".nightshift", "watcher"),
  maxSignals: 25,
  maxLogBytes: 64_000
});

/** The directories a drafted fix is allowed to touch, relative to the repository root. */
export const WRITABLE_ROOTS = Object.freeze(["src", "test", "docs"]);

/** Read one positive integer from the environment, falling back to `fallback`. */
function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Read a boolean from the environment: `0`, `false`, `no` and `off` are false. */
function flag(value, fallback) {
  if (value === undefined || value.trim() === "") return fallback;
  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

/** The extra plain-text logs the watcher reads, from a comma-separated list of paths. */
function extraLogs(root, value) {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => resolve(root, entry));
}

/**
 * Resolve the watcher configuration.
 *
 * @param projectDir the checkout the night shift watches.
 * @param overrides values a caller (or a test) pins regardless of the environment.
 * @returns the resolved configuration, with every directory absolute.
 */
export function watcherConfig(projectDir = ".", overrides = {}) {
  const env = process.env;
  const keeper = keeperConfig(projectDir, overrides);
  const inRoot = (value, fallback) => resolve(keeper.root, value ?? fallback);
  return Object.freeze({
    root: keeper.root,
    sourceDir: keeper.sourceDir,
    testDir: keeper.testDir,
    docsDir: keeper.docsDir,
    sourceExtensions: keeper.sourceExtensions,
    maxFiles: keeper.maxFiles,
    /** The night's step logs, which are the watcher's primary evidence. */
    runsDir: keeper.runsDir,
    incidentsDir: inRoot(overrides.incidentsDir ?? env.WATCHER_INCIDENTS_DIR, WATCHER_DEFAULTS.incidentsDir),
    stateDir: inRoot(overrides.stateDir ?? env.WATCHER_STATE_DIR, WATCHER_DEFAULTS.stateDir),
    /** Application logs outside `runs/` the watcher should read too. */
    logFiles: overrides.logFiles ?? extraLogs(keeper.root, env.WATCHER_LOG_FILES),
    maxSignals: positiveInteger(overrides.maxSignals ?? env.WATCHER_MAX_SIGNALS, WATCHER_DEFAULTS.maxSignals),
    maxLogBytes: positiveInteger(overrides.maxLogBytes ?? env.WATCHER_MAX_LOG_BYTES, WATCHER_DEFAULTS.maxLogBytes),
    /** `false` makes a pass report the note and the draft without writing either. */
    apply: flag(overrides.apply ?? env.WATCHER_APPLY, true),
    /** Names the step whose tool never returns, so a process can be killed inside a real pass. */
    hangAt: overrides.hangAt ?? env.WATCHER_HANG_AT,
    /** Names the step whose tool throws, so a recovery can be exercised without killing a process. */
    failAt: overrides.failAt ?? env.WATCHER_FAIL_AT
  });
}
