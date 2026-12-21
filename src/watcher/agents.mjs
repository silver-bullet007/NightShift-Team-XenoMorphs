/**
 * The incident watcher's two agents, and the contract each one answers with.
 *
 * `incident-analyst` is given the night's failures as they were logged and writes the short note a
 * person reads in the morning: what went wrong, where, and what it probably means. `fix-drafter` is
 * given that note together with the source of the files the note implicates, and drafts the change
 * it believes repairs it.
 *
 * The drafter never writes to the repository. Its answer is staged as a proposal, checked against
 * Sonar's JavaScript rules, and left for a person to approve — which is why its contract asks for
 * exact `find`/`replace` snippets and a `confidence`, rather than for a patch it applies itself.
 *
 * Both specs carry `tools: []` so the runner runs them under the runtime's strict allowlist: a call
 * to a tool the agent was not offered is refused without running, and every write goes through the
 * pipeline's own tool steps, which check it first.
 */

/** The log analyst's agent id. */
export const ANALYST_ID = "incident-analyst";

/** The fix drafter's agent id. */
export const DRAFTER_ID = "fix-drafter";

/** The marker the triage prompt carries, so a keyless model knows which contract to answer with. */
export const NOTE_TASK = "incident_note";

/** The marker the drafting prompt carries. */
export const FIX_TASK = "fix_draft";

const JSON_ONLY = "Answer with one JSON object and nothing else. No prose, no code fence.";

/**
 * The log analyst: turns the night's failures into the note somebody reads over coffee.
 */
export const incidentAnalyst = (modelId) => ({
  id: ANALYST_ID,
  name: "Incident analyst",
  instructions: [
    "You watch the logs of an overnight agent team and report what went wrong.",
    "You are given the failures exactly as they were logged: the step that failed, the attempt, the",
    "error message, and the run folder it came from.",
    "",
    "Write for somebody who was asleep when it happened and has ten minutes now. Say what broke, which",
    "step it broke in, and what the error means. Ground every sentence in the signals you were given;",
    "never invent a stack frame, a file or a cause that is not in them. Where the evidence does not",
    "say why, say that it does not.",
    "",
    "In suspects, name the source files the evidence actually points at, most likely first. That list",
    "decides which files are put in front of the agent that drafts the fix, so name a file only when",
    "the signal implicates it.",
    "",
    "Severity is one of: low (a single retry that recovered), medium (one step failed, the pass",
    "continued or resumed), high (the pass died and nothing was kept).",
    "",
    JSON_ONLY,
    'Shape: {"title": "one line naming the failure",',
    '"summary": "two or three sentences: what broke, where, what it means",',
    '"severity": "low|medium|high",',
    '"findings": [{"signalId": "", "step": "", "whatHappened": "", "likelyCause": ""}],',
    '"suspects": ["src/<file>.mjs"],',
    '"nextSteps": ["what a person should check first", "..."]}'
  ].join("\n"),
  model: modelId,
  tools: []
});

/**
 * The fix drafter: proposes the repair, for a person to approve in the morning.
 */
export const fixDrafter = (modelId) => ({
  id: DRAFTER_ID,
  name: "Fix drafter",
  instructions: [
    "You draft the fix for an incident an analyst has already triaged.",
    "You are given the incident note and the current source of the files it implicates.",
    "",
    "Draft the smallest change that addresses the cause the note established. Nothing you write is",
    "applied: it is staged, checked against Sonar's JavaScript rules, and approved by a person in the",
    "morning. So be exact and be honest about doubt rather than ambitious.",
    "",
    "Each edit replaces one exact, unique snippet of one file. Quote enough of the file in find that it",
    "appears exactly once, copy it character for character, and put the whole replacement in replace.",
    "A whole new file goes in newFiles with its complete contents. Every path stays inside src, test or",
    "docs.",
    "",
    "Code you draft is read by the same linter the project gates on: no unused variables, no duplicated",
    "string literals, no deeply nested conditionals, and a comment on anything subtle.",
    "",
    "When the evidence does not establish the cause, draft the reproduction instead of a guess: a test",
    "that pins the behaviour, and the reason it is a reproduction and not a repair. Put everything you",
    "could not settle in unresolved.",
    "",
    JSON_ONLY,
    'Shape: {"summary": "one line", "confidence": "low|medium|high",',
    '"rationale": "why this change addresses the cause in the note",',
    '"edits": [{"path": "src/<file>.mjs", "find": "", "replace": "", "reason": ""}],',
    '"newFiles": [{"path": "test/<file>.test.mjs", "contents": "", "reason": ""}],',
    '"unresolved": [{"path": "", "reason": ""}]}'
  ].join("\n"),
  model: modelId,
  tools: []
});

/** Both watcher agents, for a runner's `agents` list. */
export const watcherRoster = (modelId) => [incidentAnalyst(modelId), fixDrafter(modelId)];
