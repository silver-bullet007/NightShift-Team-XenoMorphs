/**
 * The incident folder: the note, the staged fix, and the verdict waiting for a person.
 *
 * One incident is one directory under `incidents/`, named for the instant it was raised:
 *
 *   note.md        what went wrong, as the analyst wrote it
 *   proposed/      the drafted files, laid out as they would sit in the repository
 *   before/        the original of every file the draft changes, saved when it is approved
 *   review.md      the verdict a person reads: the note, the check, and how to approve it
 *   review.json    the same verdict as data, which `approve.mjs` reads and writes back
 *
 * Nothing in `proposed/` is part of the repository until somebody approves it. That is the whole
 * point of the split: the agents may be wrong at 03:00, and a wrong patch that was never applied
 * costs a morning's reading, not a bad deploy.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { displayPath, safeTarget } from "../keeper/paths.mjs";
import { WRITABLE_ROOTS } from "./config.mjs";

/** The subdirectory holding the drafted files. */
export const PROPOSED_DIR = "proposed";

/** The subdirectory holding the original of every file an approval overwrites. */
export const BEFORE_DIR = "before";

/** The verdict file a person reads. */
export const REVIEW_PAGE = "review.md";

/** The verdict file `approve.mjs` reads and writes back. */
export const REVIEW_DATA = "review.json";

/** The note the analyst wrote. */
export const NOTE_PAGE = "note.md";

/** The states one incident moves through. */
export const INCIDENT_STATUS = Object.freeze({
  awaitingApproval: "awaiting_approval",
  approved: "approved",
  rejected: "rejected"
});

/** The folder of one incident: sortable by time, and named with the failure it came from. */
export const incidentDir = (incidentsDir, { stamp, id }) => join(incidentsDir, `${stamp}__${id}`);

/** Write one file inside an incident folder, creating the folder on the way. */
function writeInside(dir, name, body) {
  const target = join(dir, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body.endsWith("\n") ? body : `${body}\n`);
  return target;
}

/** One list of bullets, or a line saying there are none. */
const bullets = (items, empty) => (items.length === 0 ? [empty] : items.map((item) => `- ${item}`));

/** The note, as the Markdown a person opens first. */
export function renderNote(note, context) {
  const atCommit = context.commit === undefined ? "" : ` at commit ${context.commit}`;
  const findings = (note.findings ?? []).map(
    (finding) =>
      `**${finding.step ?? "unknown step"}** (signal \`${finding.signalId ?? "?"}\`): `
      + `${finding.whatHappened ?? ""} ${finding.likelyCause ?? ""}`.trim()
  );
  return [
    `# ${note.title ?? "Overnight incident"}`,
    "",
    `_Raised by the incident-analyst agent on ${context.at}${atCommit}._`,
    "",
    `**Severity:** ${note.severity ?? "unknown"}`,
    "",
    "## What went wrong",
    "",
    note.summary ?? "No summary was produced.",
    "",
    "## Findings",
    "",
    ...bullets(findings, "No individual findings were recorded."),
    "",
    "## Suspect files",
    "",
    ...bullets((note.suspects ?? []).map((path) => `\`${path}\``), "The evidence named no source file."),
    "",
    "## What to check first",
    "",
    ...bullets(note.nextSteps ?? [], "Nothing beyond the findings above.")
  ].join("\n");
}

/** Write `note.md`, or report what it would hold when writing is off. */
export function writeIncidentNote({ dir, note, context, apply }) {
  const body = renderNote(note, context);
  if (apply) writeInside(dir, NOTE_PAGE, body);
  return { page: NOTE_PAGE, bytes: body.length, applied: apply };
}

/**
 * Resolve a path a drafting agent named, inside the repository and inside one of the directories a
 * fix is allowed to touch. Anything else is refused rather than staged.
 */
export function fixTarget(root, candidate) {
  const full = safeTarget(root, String(candidate ?? ""));
  if (full === undefined) return undefined;
  const [top] = relative(root, full).split(sep);
  return WRITABLE_ROOTS.includes(top) ? full : undefined;
}

/** Apply one agent edit to the text of a file; the snippet has to appear exactly once. */
function applyEdit(text, edit) {
  const find = String(edit.find ?? "");
  if (find === "") return { error: "the edit quoted no snippet to find" };
  const occurrences = text.split(find).length - 1;
  if (occurrences === 0) return { error: "the quoted snippet is not in the file" };
  if (occurrences > 1) return { error: `the quoted snippet appears ${occurrences} times; it must be unique` };
  return { text: text.replace(find, String(edit.replace ?? "")) };
}

/** The text every edit of one file produces, or the first reason the file could not be drafted. */
function draftFile(current, edits) {
  let text = current;
  const reasons = [];
  for (const edit of edits) {
    const outcome = applyEdit(text, edit);
    if (outcome.error === undefined) text = outcome.text;
    else reasons.push(`${outcome.error} (${edit.reason ?? "no reason given"})`);
  }
  return { text, reasons };
}

/** Group an answer's edits by the file they change, keeping the order the agent wrote them in. */
function editsByPath(edits) {
  const grouped = new Map();
  for (const edit of edits) {
    const path = String(edit.path ?? "");
    if (!grouped.has(path)) grouped.set(path, []);
    grouped.get(path).push(edit);
  }
  return grouped;
}

/**
 * Stage one drafted fix as files under `proposed/`.
 *
 * @param options `dir` is the incident folder, `root` the repository, `draft` the drafter's parsed
 *   answer, and `apply` false reports what would be staged without writing it.
 * @returns `{ staged, refused, unresolved }`, where each staged entry names the repository path the
 *   file would land at and the path it is staged at now.
 */
export function stageProposal({ dir, root, draft, apply, readFile = (path) => readFileSync(path, "utf8") }) {
  const staged = [];
  const refused = [];

  const stage = (path, target, text, reason, origin) => {
    const at = join(PROPOSED_DIR, displayPath(root, target).split("/").join(sep));
    if (apply) writeInside(dir, at, text);
    staged.push({
      path,
      stagedAt: at.split(sep).join("/"),
      bytes: text.length,
      reason,
      origin,
      applied: apply,
      // The absolute path the file would land at, and its drafted text: the Sonar check needs both,
      // and needs them whether or not this pass was allowed to write the staged copy.
      target,
      text
    });
  };

  for (const [path, edits] of editsByPath(Array.isArray(draft.edits) ? draft.edits : [])) {
    const target = fixTarget(root, path);
    if (target === undefined) {
      refused.push({ path, reason: `outside the directories a fix may change (${WRITABLE_ROOTS.join(", ")})` });
      continue;
    }
    if (!existsSync(target)) {
      refused.push({ path, reason: "the file the edit changes does not exist" });
      continue;
    }
    const { text, reasons } = draftFile(readFile(target), edits);
    if (reasons.length > 0) {
      refused.push({ path, reason: reasons.join("; ") });
      continue;
    }
    stage(path, target, text, edits.map((edit) => edit.reason ?? "").filter(Boolean).join("; "), "edit");
  }

  for (const file of Array.isArray(draft.newFiles) ? draft.newFiles : []) {
    const path = String(file.path ?? "");
    const target = fixTarget(root, path);
    if (target === undefined) {
      refused.push({ path, reason: `outside the directories a fix may change (${WRITABLE_ROOTS.join(", ")})` });
      continue;
    }
    if (existsSync(target)) {
      refused.push({ path, reason: "the file already exists; a change to it must be an edit, not a new file" });
      continue;
    }
    stage(path, target, String(file.contents ?? ""), file.reason ?? "", "new");
  }

  return { staged, refused, unresolved: Array.isArray(draft.unresolved) ? draft.unresolved : [] };
}

/** The verdict, as the Markdown a person reads in the morning. */
export function renderReview(review) {
  const checks = (review.check?.files ?? []).map(
    (file) => `- \`${file.path}\`: ${file.errors} error(s), ${file.warnings} warning(s)`
  );
  const problems = (review.check?.problems ?? []).map(
    (problem) => `- \`${problem.path}\`:${problem.line} **${problem.ruleId ?? "error"}** — ${problem.message}`
  );
  return [
    `# Review: ${review.title ?? review.incidentId}`,
    "",
    `_Drafted by the fix-drafter agent on ${review.at}. Status: **${review.status}**._`,
    "",
    `**Confidence:** ${review.confidence ?? "unknown"} · **Sonar check:** ${review.check?.status ?? "not run"}`,
    "",
    "## The fix it drafted",
    "",
    review.summary ?? "No summary was produced.",
    "",
    review.rationale ?? "",
    "",
    "## Files staged",
    "",
    ...bullets(
      (review.staged ?? []).map((file) => `\`${file.path}\` (${file.origin}) — ${file.reason || "no reason given"}`),
      "Nothing was staged; there is no code to approve."
    ),
    "",
    "## Sonar's JavaScript rules, run on the draft",
    "",
    ...bullets(checks, "No file was checked."),
    ...(problems.length === 0 ? [] : ["", "### Problems", "", ...problems]),
    "",
    "## Refused",
    "",
    ...bullets(
      (review.refused ?? []).map((file) => `\`${file.path}\` — ${file.reason}`),
      "Nothing was refused."
    ),
    "",
    "## Left unresolved",
    "",
    ...bullets(
      (review.unresolved ?? []).map((item) => `\`${item.path ?? "?"}\` — ${item.reason}`),
      "Nothing was left unresolved."
    ),
    "",
    "## Approving it",
    "",
    "```",
    `npm run watcher:approve -- ${review.incidentId}`,
    `npm run watcher:reject -- ${review.incidentId} "why it is wrong"`,
    "```",
    "",
    "Approving copies every staged file into the repository and saves the original under",
    `\`${BEFORE_DIR}/\`. Nothing is committed for you: read the diff, run \`npm run check\`, commit it yourself.`
  ].join("\n");
}

/** Write `review.md` and `review.json`. */
export function writeReview({ dir, review, apply }) {
  if (!apply) return { page: REVIEW_PAGE, applied: false };
  writeInside(dir, REVIEW_PAGE, renderReview(review));
  writeInside(dir, REVIEW_DATA, JSON.stringify(review, null, 2));
  return { page: REVIEW_PAGE, applied: true };
}

/** Read one incident's verdict. */
export const readReview = (dir) => JSON.parse(readFileSync(join(dir, REVIEW_DATA), "utf8"));

/** Every incident folder that holds a verdict, oldest first. */
export function listIncidents(incidentsDir) {
  if (!existsSync(incidentsDir)) return [];
  return readdirSync(incidentsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(incidentsDir, entry.name))
    .filter((dir) => existsSync(join(dir, REVIEW_DATA)))
    .sort()
    .map((dir) => ({ dir, review: readReview(dir) }));
}

/** Every staged file of an incident, as `{ path, staged }` absolute pairs. */
function stagedFiles(dir, review) {
  return (review.staged ?? []).map((file) => ({
    path: file.path,
    staged: join(dir, ...file.stagedAt.split("/"))
  }));
}

/**
 * Approve an incident: copy every staged file into the repository, keeping the original.
 *
 * The commit is deliberately left to the person: this lands the change in the working tree and
 * nothing else, so the diff is read before it becomes history.
 */
export function approveIncident(dir, { root, at = new Date().toISOString(), by = "" } = {}) {
  const review = readReview(dir);
  if (review.status !== INCIDENT_STATUS.awaitingApproval) {
    throw new Error(`incident ${review.incidentId} is already ${review.status}`);
  }
  const applied = [];
  for (const file of stagedFiles(dir, review)) {
    const target = fixTarget(root, file.path);
    if (target === undefined) throw new Error(`${file.path} is outside the directories a fix may change`);
    if (existsSync(target)) {
      const backup = join(dir, BEFORE_DIR, ...file.path.split("/"));
      mkdirSync(dirname(backup), { recursive: true });
      copyFileSync(target, backup);
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file.staged, target);
    applied.push(file.path);
  }
  const next = { ...review, status: INCIDENT_STATUS.approved, approvedAt: at, approvedBy: by, applied };
  writeReview({ dir, review: next, apply: true });
  return { incidentId: review.incidentId, applied };
}

/** Reject an incident: the draft stays in the folder as a record, and nothing is applied. */
export function rejectIncident(dir, { reason = "", at = new Date().toISOString() } = {}) {
  const review = readReview(dir);
  const next = { ...review, status: INCIDENT_STATUS.rejected, rejectedAt: at, rejectedReason: reason };
  writeReview({ dir, review: next, apply: true });
  return { incidentId: review.incidentId, reason };
}
