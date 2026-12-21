/**
 * The morning review: what the night left, and the two answers you can give it.
 *
 *   node src/watcher/approve.mjs list .                 every incident and its state
 *   node src/watcher/approve.mjs show . <incident>      the verdict, as data
 *   node src/watcher/approve.mjs approve . <incident>   copy the staged files into the repository
 *   node src/watcher/approve.mjs reject . <incident> "why"
 *
 * Approving copies the drafted files into the working tree and keeps the original of each under the
 * incident's `before/` folder. It does not commit, and it does not push: the point of staging the
 * fix overnight is that a person reads the diff before it becomes history.
 */
import { isMain } from "../lib/jsonl.mjs";
import { loadKeeperEnv } from "../keeper/config.mjs";
import { displayPath } from "../keeper/paths.mjs";
import { watcherConfig } from "./config.mjs";
import { INCIDENT_STATUS, approveIncident, listIncidents, rejectIncident } from "./incidents.mjs";

/** Resolve the configuration the CLI reads the incidents folder from. */
function prepare(projectDir, overrides) {
  loadKeeperEnv(projectDir);
  return watcherConfig(projectDir, overrides);
}

/**
 * Find one incident by id.
 *
 * The id is the incident folder's name. A unique suffix of it is accepted too, so the short signal
 * id a log line quotes is enough to name it on the command line.
 */
export function findIncident(config, id) {
  const all = listIncidents(config.incidentsDir);
  const exact = all.find((item) => item.review.incidentId === id);
  if (exact !== undefined) return exact;
  const matches = all.filter((item) => item.review.incidentId.includes(id));
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) throw new Error(`no incident matches ${id}`);
  throw new Error(`${id} matches ${matches.length} incidents: ${matches.map((item) => item.review.incidentId).join(", ")}`);
}

/** Every incident, as the morning list reads it. */
export function listForReview(projectDir = ".", { overrides } = {}) {
  const config = prepare(projectDir, overrides);
  return listIncidents(config.incidentsDir).map((item) => ({
    incidentId: item.review.incidentId,
    status: item.review.status,
    severity: item.review.severity,
    confidence: item.review.confidence,
    check: item.review.check?.status,
    staged: (item.review.staged ?? []).map((file) => file.path),
    dir: displayPath(config.root, item.dir)
  }));
}

/** Approve one incident: the staged files land in the working tree, nothing is committed. */
export function approve(projectDir = ".", id, { by = "", overrides } = {}) {
  const config = prepare(projectDir, overrides);
  const { dir } = findIncident(config, id);
  return approveIncident(dir, { root: config.root, by });
}

/** Reject one incident: the draft stays as a record, and nothing is applied. */
export function reject(projectDir = ".", id, { reason = "", overrides } = {}) {
  const config = prepare(projectDir, overrides);
  const { dir } = findIncident(config, id);
  return rejectIncident(dir, { reason });
}

/** The verdict of one incident, as data. */
export function show(projectDir = ".", id, { overrides } = {}) {
  const config = prepare(projectDir, overrides);
  return findIncident(config, id).review;
}

/** One line of the morning list. */
function reviewLine(item) {
  const waiting = item.status === INCIDENT_STATUS.awaitingApproval ? " <- waiting for you" : "";
  return `${item.incidentId}  ${item.status}  severity=${item.severity} check=${item.check} `
    + `staged=${item.staged.length}${waiting}`;
}

/** The CLI: `list`, `show`, `approve` and `reject`. */
export function main(argv) {
  const positional = argv.filter((arg) => !arg.startsWith("-"));
  const [command = "list", projectDir = ".", id, reason] = positional;

  if (command === "list") {
    const items = listForReview(projectDir);
    if (items.length === 0) console.log("no incidents; the nights have been quiet.");
    for (const item of items) console.log(reviewLine(item));
    return 0;
  }
  if (id === undefined) {
    console.error(`${command} needs an incident id. Run "list" to see them.`);
    return 64;
  }
  if (command === "show") {
    console.log(JSON.stringify(show(projectDir, id), null, 2));
    return 0;
  }
  if (command === "approve") {
    const result = approve(projectDir, id);
    console.log(`approved ${result.incidentId}: ${result.applied.join(", ") || "nothing to apply"}`);
    console.log("read the diff (`git diff`), run `npm run check`, then commit it yourself.");
    return 0;
  }
  if (command === "reject") {
    const result = reject(projectDir, id, { reason: reason ?? "" });
    const why = result.reason === "" ? "" : `: ${result.reason}`;
    console.log(`rejected ${result.incidentId}${why}`);
    return 0;
  }
  console.error(`unknown command: ${command}. Use "list", "show", "approve" or "reject".`);
  return 64;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
