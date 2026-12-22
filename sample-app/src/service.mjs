/**
 * The service that prices a batch of orders, and the log it leaves behind.
 *
 * Each order goes through the same named operations, and every one of them is recorded to a run
 * folder under `runs/` — the same timestamped step log the agents write, so the incident watcher
 * reads this program's failures with no extra configuration. An operation that throws is recorded
 * as `workflow.step.failed` against *the name of the operation that threw*, which is what lets the
 * analyst agent point at the source file responsible.
 *
 * The batch does not stop at the first bad order: it records the failure, moves to the next order,
 * and reports the run as failed at the end. A night of orders therefore leaves one log holding
 * everything that went wrong in it.
 */
import { openRunLog } from "../../src/keeper/journal.mjs";
import { buildInvoice } from "./invoice.mjs";
import { orderTotal } from "./pricing.mjs";

/** The operations one order goes through, named as the log and the watcher see them. */
const OPERATIONS = Object.freeze([
  { step: "orderTotal", run: (order) => ({ pence: orderTotal(order) }) },
  { step: "buildInvoice", run: (order) => ({ invoiced: buildInvoice(order).formatted }) }
]);

/** Run one order through every operation, recording each; stop that order at its first failure. */
function priceOrder(log, order) {
  for (const operation of OPERATIONS) {
    try {
      log.record("order.priced", operation.step, { reference: order.reference, ...operation.run(order) });
    } catch (error) {
      log.record("workflow.step.failed", operation.step, {
        status: "failed",
        attempt: 1,
        reference: order.reference,
        error: { message: error.message }
      });
      return { reference: order.reference, step: operation.step, message: error.message };
    }
  }
  return undefined;
}

/**
 * Price a batch of orders.
 *
 * @param orders the orders to price.
 * @param options `runsDir` is the folder the run log is written into, and `runId` names the folder.
 * @returns `{ log, orders, failures }` — the run folder, how many orders were taken on, and the
 *   orders that could not be invoiced.
 */
export function processBatch(orders, { runsDir, runId = "orders" }) {
  const log = openRunLog(runsDir, { runId });
  log.record("run.started", undefined, { orders: orders.length });

  const failures = orders.map((order) => priceOrder(log, order)).filter((failure) => failure !== undefined);
  const failed = failures.length > 0;
  log.record("run.finished", undefined, {
    status: failed ? "failed" : "succeeded",
    orders: orders.length,
    failed: failures.length,
    ...(failed ? { error: { message: `${failures[0].step}: ${failures[0].message}` } } : {})
  });

  return { log: log.dir, orders: orders.length, failures };
}
