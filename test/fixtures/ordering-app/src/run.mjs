/**
 * Price tonight's orders.
 *
 *   node sample-app/src/run.mjs
 *
 * Writes one run folder under `sample-app/runs/` and exits non-zero when an order could not be
 * invoiced, so whatever runs it on a timer sees a bad batch. The incident watcher reads that same
 * folder and raises what went wrong as an incident for the morning.
 */
import { argv } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { processBatch } from "./service.mjs";

/** Whether this module was started directly, rather than imported by something else. */
const startedDirectly = () => argv[1] !== undefined && import.meta.url === pathToFileURL(argv[1]).href;

/** The night's orders. A fixed batch, so two runs are comparable. */
export const ORDERS = Object.freeze([
  { reference: "SO-4401", items: [{ sku: "desk-lamp", quantity: 2 }] },
  { reference: "SO-4402", items: [{ sku: "oak-stool", quantity: 1 }, { sku: "wool-throw", quantity: 2 }] },
  { reference: "SO-4403", items: [{ sku: "wool-throw", quantity: 1 }] }
]);

/** The run folder the batch writes into: `sample-app/runs/`. */
export const runsDir = () => fileURLToPath(new URL("../runs", import.meta.url));

if (startedDirectly()) {
  const result = processBatch(ORDERS, { runsDir: runsDir() });
  console.log(`priced ${result.orders} order(s); log: ${result.log}`);
  for (const failure of result.failures) {
    console.error(`FAILED ${failure.reference} at ${failure.step}: ${failure.message}`);
  }
  if (result.failures.length > 0) {
    console.error("the watcher will read this run folder and raise it as an incident.");
  }
  process.exit(result.failures.length > 0 ? 1 : 0);
}
