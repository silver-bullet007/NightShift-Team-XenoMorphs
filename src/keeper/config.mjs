/**
 * Where the keepers look, where they write, and how much they are allowed to touch.
 *
 * Every value comes from the environment, so one `.env` file configures a checkout (see
 * `.env.example`). `loadKeeperEnv()` reads that file when Node has not already been given one with
 * `--env-file`, which keeps `node src/keeper/run.mjs` and a cron line behaving the same.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** The default directory names, so a test can reuse them instead of repeating the strings. */
export const KEEPER_DEFAULTS = Object.freeze({
  sourceDir: "src",
  testDir: "test",
  docsDir: "docs",
  runsDir: "runs",
  stateDir: join(".nightshift", "keeper"),
  maxFiles: 25,
  maxFileBytes: 24_000
});

/** Source files the keepers read and document. */
const SOURCE_EXTENSIONS = Object.freeze([".mjs", ".js", ".cjs", ".mts", ".ts"]);

/** Load `.env` from the project, unless the process was started with its own env file. */
export function loadKeeperEnv(projectDir = ".") {
  const file = join(projectDir, ".env");
  if (!existsSync(file) || process.env.KEEPER_ENV_LOADED === "1") return false;
  process.loadEnvFile(file);
  process.env.KEEPER_ENV_LOADED = "1";
  return true;
}

/** Read one positive integer from the environment, falling back to `fallback`. */
function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Read a boolean from the environment: `0`, `false` and `no` are false, anything else is true. */
function flag(value, fallback) {
  if (value === undefined || value.trim() === "") return fallback;
  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

/**
 * Resolve the keeper configuration.
 *
 * @param projectDir the checkout the keepers watch. `KEEPER_TARGET_DIR` overrides it, so one
 *   installation can keep another repository's documentation and tests up to date.
 * @param overrides values a caller (or a test) pins regardless of the environment.
 * @returns the resolved configuration, with every directory absolute.
 */
export function keeperConfig(projectDir = ".", overrides = {}) {
  const env = process.env;
  const root = resolve(overrides.root ?? env.KEEPER_TARGET_DIR ?? projectDir);
  const inRoot = (value, fallback) => resolve(root, value ?? fallback);
  return Object.freeze({
    root,
    sourceDir: inRoot(overrides.sourceDir ?? env.KEEPER_SOURCE_DIR, KEEPER_DEFAULTS.sourceDir),
    testDir: inRoot(overrides.testDir ?? env.KEEPER_TEST_DIR, KEEPER_DEFAULTS.testDir),
    docsDir: inRoot(overrides.docsDir ?? env.KEEPER_DOCS_DIR, KEEPER_DEFAULTS.docsDir),
    runsDir: inRoot(overrides.runsDir ?? env.KEEPER_RUNS_DIR, KEEPER_DEFAULTS.runsDir),
    stateDir: inRoot(overrides.stateDir ?? env.KEEPER_STATE_DIR, KEEPER_DEFAULTS.stateDir),
    sourceExtensions: SOURCE_EXTENSIONS,
    maxFiles: positiveInteger(overrides.maxFiles ?? env.KEEPER_MAX_FILES, KEEPER_DEFAULTS.maxFiles),
    maxFileBytes: positiveInteger(
      overrides.maxFileBytes ?? env.KEEPER_MAX_FILE_BYTES,
      KEEPER_DEFAULTS.maxFileBytes
    ),
    /** `false` makes a run propose its doc and test edits without writing them. */
    apply: flag(overrides.apply ?? env.KEEPER_APPLY, true),
    /** Names the step whose tool hangs forever, so the crash-and-resume test can kill a real run. */
    hangAt: overrides.hangAt ?? env.KEEPER_HANG_AT,
    /**
     * Names the step whose tool throws, so a recovery can be exercised without killing a process:
     * the pass fails there, leaves its checkpoint, and the next one continues from it.
     */
    failAt: overrides.failAt ?? env.KEEPER_FAIL_AT
  });
}
