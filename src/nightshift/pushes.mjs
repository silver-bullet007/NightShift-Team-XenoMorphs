/**
 * A day's pushes to the watched checkout, and what each one gives the agents to do.
 *
 * These are the changes a team makes to `sample-app/` — not a fixture, but the real edits, applied to
 * the real files and committed one at a time. The set is chosen so that every kind of work the night
 * shift exists for actually arrives:
 *
 *   a new module              a page the doc-keeper has to write from nothing
 *   a renamed field           unit tests that name the old key, and a caller the refactor forgot
 *   a changed parameter list  a call every affected test makes differently
 *   a dropped export          a test that imports something gone
 *   a new required rule       a program that throws at runtime, which the watcher triages
 *   a repair                  the program recovering, so the night has an arc and not only a wound
 *
 * `scripts/day-of-pushes.mjs` applies them all at once, as a day the keepers find in the morning.
 * `traffic.mjs` applies them one at a time across a shift, so the night produces its own commits.
 *
 * Each edit quotes an exact, unique snippet. A snippet that is missing means the push has already
 * been applied, and one that appears twice means the push is ambiguous: either way it is refused
 * rather than applied approximately.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { diffModule, summarizeModule } from "../keeper/symbols.mjs";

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
    expect: "a renamed rule: the tests that name taxRate, and an invoice that still asks for it",
    breaks: "buildInvoice now asks for a pricing rule that no longer exists"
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
    message: "Offer gift wrapping",
    body: "Wrapping is a flat charge per order, so it belongs with the other money rules.",
    edits: [
      {
        path: "src/pricing.mjs",
        find: "    roundTo: 2\n  }\n});",
        replace: "    roundTo: 2,\n    giftWrapPence: 250\n  }\n});"
      }
    ],
    expect: "a new pricing rule to document, beside the ones already there"
  },
  {
    message: "Print the currency symbol on every invoice",
    body: "An invoice that only names the currency code reads like a receipt from a bank. The symbol "
      + "is a rule an invoice cannot be built without.",
    edits: [
      {
        path: "src/invoice.mjs",
        find: 'const REQUIRED_RULES = Object.freeze(["currency", "taxRate"]);',
        replace: 'const REQUIRED_RULES = Object.freeze(["currency", "taxRate", "symbol"]);'
      }
    ],
    expect: "a rule the invoice now insists on",
    breaks: "the symbol was never added to the pricing rules, so every invoice names two missing rules"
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
  },
  {
    message: "Say what weightOf weighs and in what",
    body: "weightOf said neither what it weighed nor in what unit. It is orderWeightGrams now, and "
      + "shipping asks for it by that name.",
    edits: [
      {
        path: "src/catalog.mjs",
        find: "export function weightOf(items) {",
        replace: "export function orderWeightGrams(items) {"
      },
      {
        path: "src/shipping.mjs",
        find: 'import { weightOf } from "./catalog.mjs";',
        replace: 'import { orderWeightGrams } from "./catalog.mjs";'
      },
      {
        path: "src/shipping.mjs",
        find: "  return weightOf(order.items) <= SHIPPING_RULES.defaults.expressMaxGrams;",
        replace: "  return orderWeightGrams(order.items) <= SHIPPING_RULES.defaults.expressMaxGrams;"
      }
    ],
    expect: "an export renamed, named by the tests that call it"
  },
  {
    message: "Ask the pricing rules for the names they actually have",
    body: "Invoices were still asking for taxRate, which was renamed two pushes ago, and for a symbol "
      + "nobody had added. Both are fixed: the rules carry a symbol, and the invoice asks for "
      + "taxPercent.",
    edits: [
      {
        path: "src/pricing.mjs",
        find: "    giftWrapPence: 250\n  }\n});",
        replace: '    giftWrapPence: 250,\n    symbol: "GBP"\n  }\n});'
      },
      {
        path: "src/invoice.mjs",
        find: 'const REQUIRED_RULES = Object.freeze(["currency", "taxRate", "symbol"]);',
        replace: 'const REQUIRED_RULES = Object.freeze(["currency", "taxPercent", "symbol"]);'
      }
    ],
    expect: "a rule added, and the repair for the night's incidents",
    repairs: "every order can be invoiced again"
  }
]);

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
export function gitBinary() {
  const pinned = process.env.NIGHTSHIFT_GIT;
  const candidates = pinned === undefined ? GIT_CANDIDATES : [pinned, ...GIT_CANDIDATES];
  const found = candidates.find((candidate) => isAbsolute(candidate) && existsSync(candidate));
  if (found === undefined) {
    throw new Error("git was not found at a known absolute path: set NIGHTSHIFT_GIT, or commit the pushes yourself");
  }
  return found;
}

/**
 * One of the app's files as it stands, or `undefined` when the push is the one that creates it.
 *
 * `staged` holds what an earlier push of the same run left behind, so a dry run reads the day as it
 * will actually land. The text is normalised to one line ending whatever the checkout wrote, because
 * a snippet quoted here with `\n` would otherwise miss a file a CRLF checkout handed back, and the
 * push would look as though somebody had already applied it.
 */
function readApp(root, path, staged) {
  if (staged.has(path)) return staged.get(path);
  const full = join(root, path);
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
 * @param root the watched checkout.
 * @param push one entry of `PUSHES`.
 * @param staged what earlier pushes of this run left behind, keyed by path.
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

/** Whether a push can still be applied to the checkout as it stands. */
export function pushPending(root, push) {
  try {
    planPush(root, push);
    return true;
  } catch {
    return false;
  }
}

/**
 * The change records the keepers' own symbol reader produces for one touched file.
 *
 * Reported rather than asserted: what the agents will be given is whatever this says, so a push
 * whose effect on them is nothing says nothing.
 */
export function changeRecords(appName, path, { before, after }) {
  const repoRelative = `${appName}/${path}`;
  const previous = before === undefined ? undefined : summarizeModule(repoRelative, before);
  return diffModule(repoRelative, previous, summarizeModule(repoRelative, after));
}

/** Write one push's files into the app. */
export function writePush(root, touched) {
  for (const [path, { after }] of touched) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, after);
  }
}

/** Run one git command, and fail loudly rather than carrying on with a half-made commit. */
function git(binary, root, args) {
  const result = spawnSync(binary, args, { cwd: root, stdio: "pipe", shell: false, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} exited with ${result.status}: ${(result.stderr ?? "").trim()}`);
  }
  return (result.stdout ?? "").trim();
}

/**
 * Commit one push, staging the files that push touched and nothing else.
 *
 * Only its own files on purpose. The agents write into the same checkout — pages under `docs/`, the
 * test edits the mender made — and staging the whole tree would fold their work into whichever
 * commit the team happened to push next. Left out, it stays in the working tree, so in the morning
 * `git log` is what the team pushed and `git status` is what the night wrote.
 *
 * @param root the watched checkout.
 * @param push the push being committed.
 * @param files the paths it touched, relative to `root`.
 * @returns the short commit the push became.
 */
export function commitPush(root, push, files) {
  const binary = gitBinary();
  git(binary, root, ["add", "--", ...files]);
  git(binary, root, ["commit", "-q", "-m", push.message, "-m", push.body, "--", ...files]);
  return git(binary, root, ["rev-parse", "--short", "HEAD"]);
}
