/**
 * A day of pushes to the sample app, as the night shift will find them.
 *
 *   node scripts/day-of-pushes.mjs              apply the day and commit each push
 *   node scripts/day-of-pushes.mjs --dry-run    print the plan and change nothing
 *   node scripts/day-of-pushes.mjs --no-commit  write the changes, leave committing to you
 *
 * Four pushes, each the kind of change that gives the agents something real to do:
 *
 *   1. a new module                  -> a page the doc-keeper has to write from nothing
 *   2. a renamed pricing rule        -> a unit test the test-mender has to mend, and a program that
 *                                      now throws at runtime, which is the watcher's incident
 *   3. a new parameter on an export  -> a call every affected test makes differently
 *   4. an export dropped             -> a test that names something which no longer exists
 *
 * Nothing about the work is asserted: after each push the script reads the module back and prints
 * the change records the keepers' own symbol reader produces for it, so the day's effect on the
 * agents is shown rather than claimed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { baselineFile } from "../src/keeper/changes.mjs";
import { KEEPER_DEFAULTS } from "../src/keeper/config.mjs";
import { diffModule, summarizeModule } from "../src/keeper/symbols.mjs";

/** The checkout the day is pushed to, relative to this repository. */
const APP_DIR = "sample-app";

/** The new module push 1 adds. */
const SHIPPING_MODULE = `/**
 * What it costs to ship an order, and how fast.
 */
import { weightOf } from "./catalog.mjs";

/** The shipping rules an order is charged under. */
export const SHIPPING_RULES = Object.freeze({
  name: "shipping",
  defaults: {
    standardPence: 395,
    expressPence: 895,
    freeOverPence: 7_500,
    expressMaxGrams: 5_000
  }
});

/** Whether an order is light enough to go express. */
export function canGoExpress(order) {
  return weightOf(order.items) <= SHIPPING_RULES.defaults.expressMaxGrams;
}

/**
 * What shipping one order costs, in pence.
 *
 * @param order the order to ship.
 * @param options \`express\` asks for the faster service, which a heavy order cannot have.
 * @param netPence the order's net total, which decides whether shipping is free.
 */
export function shippingPence(order, { express = false } = {}, netPence = 0) {
  const rules = SHIPPING_RULES.defaults;
  if (netPence >= rules.freeOverPence) return 0;
  return express && canGoExpress(order) ? rules.expressPence : rules.standardPence;
}
`;

/** The day, in the order a team pushes it. */
export const PUSHES = Object.freeze([
  {
    message: "Add express shipping",
    body: "Shipping is charged per order, free over a threshold, and express is refused for an order "
      + "too heavy to carry it.",
    newFiles: [{ path: "src/shipping.mjs", contents: SHIPPING_MODULE }],
    expect: "a module nobody has documented yet"
  },
  {
    message: "Express the tax rate as a percentage",
    body: "taxRate was a fraction, which read badly next to every other rule. It is taxPercent now, "
      + "and orderTotal divides by a hundred.",
    edits: [
      { path: "src/pricing.mjs", find: "    taxRate: 0.2,", replace: "    taxPercent: 20," },
      {
        path: "src/pricing.mjs",
        find: "  return Math.round(netTotal(order) * (1 + rules.taxRate));",
        replace: "  return Math.round(netTotal(order) * (1 + rules.taxPercent / 100));"
      }
    ],
    expect: "a renamed rule: the tests that name taxRate, and an invoice that still asks for it"
  },
  {
    message: "Charge shipping on the order total",
    body: "orderTotal takes the shipping it should add, so a caller that has already worked out "
      + "postage does not have to add it on afterwards.",
    edits: [
      {
        path: "src/pricing.mjs",
        find: "export function orderTotal(order, rules = PRICING_RULES.defaults) {\n"
          + "  return Math.round(netTotal(order) * (1 + rules.taxPercent / 100));",
        replace: "export function orderTotal(order, rules = PRICING_RULES.defaults, shippingPence = 0) {\n"
          + "  return Math.round(netTotal(order) * (1 + rules.taxPercent / 100)) + shippingPence;"
      }
    ],
    expect: "a changed parameter list on the function every pricing test calls"
  },
  {
    message: "Drop the deprecated priceOf helper",
    body: "Everything that priced a sku went through the product itself a long time ago. The helper "
      + "is gone; the catalogue still hands back the product.",
    edits: [
      {
        path: "src/catalog.mjs",
        find: "/**\n * The price of one SKU, in pence.\n *\n"
          + " * Kept for the callers that only ever wanted a price. Pricing itself reads the product, because it\n"
          + " * needs the weight too.\n */\nexport function priceOf(sku) {\n"
          + "  const product = productOf(sku);\n"
          + "  if (product === undefined) throw new Error(`unknown sku: ${sku}`);\n"
          + "  return product.pence;\n}\n\n",
        replace: ""
      }
    ],
    expect: "an export that is gone, named by a test that still imports it"
  }
]);

/**
 * One of the app's files as it stands, or `undefined` when the push is the one that creates it.
 *
 * `staged` holds what an earlier push in this run left behind, so a dry run reads the day as it will
 * actually land — push 3 edits the lines push 2 wrote, whether or not either was written to disk.
 */
function readApp(root, path, staged) {
  if (staged.has(path)) return staged.get(path);
  const full = join(root, path);
  // Read with one line ending, whatever the checkout wrote: a snippet this script quotes with \n
  // would otherwise miss a file a CRLF checkout handed back, and the push would look already applied.
  return existsSync(full) ? readFileSync(full, "utf8").replaceAll("\r\n", "\n") : undefined;
}

/** Apply one edit to a file's text. The snippet has to be there, and has to be there once. */
function applyEdit(text, edit) {
  if (text === undefined) throw new Error(`${edit.path} does not exist, so it cannot be edited`);
  const occurrences = text.split(edit.find).length - 1;
  if (occurrences === 0) {
    throw new Error(`${edit.path}: the snippet this push replaces is not there. Already applied?`);
  }
  if (occurrences > 1) throw new Error(`${edit.path}: the snippet appears ${occurrences} times, so it is ambiguous`);
  return text.replace(edit.find, edit.replace);
}

/**
 * Work out what one push does to the app, without writing anything.
 *
 * @returns a map of the files it touches, each with the text before and the text after.
 */
export function planPush(root, push, staged = new Map()) {
  const touched = new Map();
  const after = (path) => (touched.has(path) ? touched.get(path).after : readApp(root, path, staged));

  for (const file of push.newFiles ?? []) {
    if (after(file.path) !== undefined) throw new Error(`${file.path} already exists. Already applied?`);
    touched.set(file.path, { before: undefined, after: file.contents });
  }
  for (const edit of push.edits ?? []) {
    const before = touched.get(edit.path)?.before ?? readApp(root, edit.path, staged);
    touched.set(edit.path, { before, after: applyEdit(after(edit.path), edit) });
  }
  return touched;
}

/** The change records the keepers' own symbol reader produces for one touched file. */
function recordsFor(path, { before, after }) {
  const repoRelative = `${APP_DIR}/${path}`;
  const previous = before === undefined ? undefined : summarizeModule(repoRelative, before);
  return diffModule(repoRelative, previous, summarizeModule(repoRelative, after));
}

/** Write one push's files into the app. */
function writePush(root, touched) {
  for (const [path, { after }] of touched) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, after);
  }
}

/** Where git is installed, as absolute paths. */
const GIT_CANDIDATES = Object.freeze([
  "C:/Program Files/Git/cmd/git.exe",
  "C:/Program Files (x86)/Git/cmd/git.exe",
  "/usr/bin/git",
  "/usr/local/bin/git",
  "/opt/homebrew/bin/git"
]);

/**
 * The git binary, as an absolute path.
 *
 * Spawning `git` by name would resolve it through `PATH`, where a writeable directory earlier in the
 * list decides what actually runs. So the binary is taken from `NIGHTSHIFT_GIT` when that names an
 * absolute path, and otherwise from the standard install locations — and a run that can find neither
 * says so instead of executing whatever it was handed.
 */
function gitBinary() {
  const pinned = process.env.NIGHTSHIFT_GIT;
  const candidates = pinned === undefined ? GIT_CANDIDATES : [pinned, ...GIT_CANDIDATES];
  const found = candidates.find((candidate) => isAbsolute(candidate) && existsSync(candidate));
  if (found === undefined) {
    throw new Error("git was not found at a known absolute path: set NIGHTSHIFT_GIT, or use --no-commit");
  }
  return found;
}

/** Run one git command, and fail loudly rather than carrying on with a half-made commit. */
function git(binary, args) {
  const result = spawnSync(binary, args, { stdio: "inherit", shell: false });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} exited with ${result.status}`);
}

/** Commit one push, staging the sample app and nothing else. */
function commitPush(push) {
  const binary = gitBinary();
  git(binary, ["add", "--", APP_DIR]);
  git(binary, ["commit", "-q", "-m", push.message, "-m", push.body]);
}

/** Push one change set, printing what the keepers will see in it. */
function pushOne(root, push, index, { write, commit, staged }) {
  console.log(`\npush ${index + 1}/${PUSHES.length}: ${push.message}`);
  const touched = planPush(root, push, staged);
  for (const [path, change] of touched) {
    staged.set(path, change.after);
  }
  for (const [path, change] of touched) {
    const records = recordsFor(path, change);
    const detail = records.map((record) => `${record.change} (${record.detail})`).join(", ");
    console.log(`  ${APP_DIR}/${path}: ${detail === "" ? "no change the keepers track" : detail}`);
  }
  console.log(`  the agents get: ${push.expect}`);
  if (!write) return;
  writePush(root, touched);
  if (commit) commitPush(push);
}

/** The CLI. */
export function main(argv) {
  const write = !argv.includes("--dry-run");
  const commit = write && !argv.includes("--no-commit");
  const root = resolve(process.cwd(), APP_DIR);
  if (!existsSync(root)) {
    console.error(`${APP_DIR}/ is not here; run this from the repository root.`);
    return 1;
  }
  // Without a baseline the keepers have never caught up with the app, so tonight's pass would read
  // every module as new — and a new module forces no test to be mended, which is half the demo.
  if (!existsSync(baselineFile(join(root, KEEPER_DEFAULTS.stateDir))) && !argv.includes("--force")) {
    console.error(`the keepers have never caught up with ${APP_DIR}/, so they would see the whole app as new`);
    console.error("and have no test to mend. Run last night's catch-up pass first:");
    console.error("  node src/keeper/overnight.mjs init sample-app");
    console.error("  npm run demo:keeper");
    console.error("Then run this again, or pass --force to push the day anyway.");
    return 1;
  }

  console.log(write ? `pushing a day of changes to ${APP_DIR}/` : `a day of changes to ${APP_DIR}/, unapplied`);
  const staged = new Map();
  try {
    PUSHES.forEach((push, index) => pushOne(root, push, index, { write, commit, staged }));
  } catch (error) {
    console.error(`\nstopped: ${error.message}`);
    return 1;
  }

  if (!write) return 0;
  console.log("\nthe day is in. Tonight's work, in order:");
  console.log("  node src/keeper/overnight.mjs handover sample-app   # document it, mend the tests");
  console.log("  node sample-app/src/run.mjs                         # the program now fails on an order");
  console.log("  node src/watcher/run.mjs run sample-app             # triage that failure, draft the fix");
  console.log("  node src/watcher/approve.mjs list sample-app        # what is waiting for you");
  return 0;
}

process.exit(main(process.argv.slice(2)));
