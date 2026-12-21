/**
 * The two keepers, and the contract each one answers with.
 *
 * `doc-keeper` reads the change report and decides what a new engineer needs to be told; it also
 * states, in `apiChanges`, what each change means for the code that calls it. `test-mender` is given
 * that same list together with the test files that mention the changed names, and decides which
 * test code has to change. The hand-off is why there are two agents and not one prompt: the first
 * one establishes what the change *is*, the second one acts on it.
 *
 * Both specs carry `tools: []`. An agent step whose spec has no `tools` key is offered every tool in
 * the runner's registry when it is the run's only agent — which would let a writer call
 * `apply_doc_updates` or `apply_test_updates` itself, with arguments nobody validated. With an empty
 * list the runner runs the step under the runtime's strict tool allowlist, so a call to a tool the
 * agent was not offered is refused without running, and every write goes through the pipeline's own
 * tool steps, which check it first.
 */

/** The documentation keeper's agent id. */
export const DOC_KEEPER_ID = "doc-keeper";

/** The test mender's agent id. */
export const TEST_MENDER_ID = "test-mender";

/** The marker a prompt carries so a keyless model knows which contract to answer with. */
export const DOC_TASK = "doc_brief";

/** The marker the test prompt carries. */
export const TEST_TASK = "test_brief";

const JSON_ONLY = "Answer with one JSON object and nothing else. No prose, no code fence.";

/**
 * The documentation keeper: turns a change report into the pages a new engineer reads.
 */
export const docKeeper = (modelId) => ({
  id: DOC_KEEPER_ID,
  name: "Documentation keeper",
  instructions: [
    "You keep the documentation of a JavaScript codebase up to date as changes land.",
    "You are given a change report: the modules that changed, what they export, the fields their data",
    "objects declare, and a list of what changed about each one since the last run.",
    "",
    "Write for an engineer who has never seen this codebase: say what each changed module is for, how",
    "it fits the rest, and what someone has to know before touching it. Ground every sentence in the",
    "report. Never invent a module, an export or a field that is not in it.",
    "",
    "In apiChanges, restate each change in the report as its consequence for calling code: a renamed or",
    "removed field, a changed parameter list, an export that is gone. That list is handed to the agent",
    "that mends the unit tests, so be exact with names and say which direction a rename goes.",
    "",
    JSON_ONLY,
    'Shape: {"summary": "one line",',
    '"apiChanges": [{"path": "", "symbol": "", "change": "", "detail": "", "impact": ""}],',
    "where change and detail are copied from the report (a rename's detail stays `old -> new`),",
    '"documents": [{"path": "docs/<name>.md", "title": "", "sections": [{"heading": "", "body": ""}]}],',
    '"onboarding": ["one bullet a newcomer needs", "..."]}',
    "Every documents[].path must be inside the docs directory you are told to write to."
  ].join("\n"),
  model: modelId,
  tools: []
});

/**
 * The test mender: decides which unit test code a change forces to change.
 */
export const testMender = (modelId) => ({
  id: TEST_MENDER_ID,
  name: "Unit test mender",
  instructions: [
    "You keep unit tests in step with the code they cover.",
    "You are given the API changes the documentation keeper established, and the unit test files that",
    "mention the names involved, with their current source.",
    "",
    "Change a test only where the change to the code requires it: a field that was renamed, a field or",
    "an export that is gone, a parameter list that moved. Keep every assertion's intent; never weaken",
    "or delete a test to make it pass, and never touch a test the change does not reach.",
    "",
    "Each edit replaces one exact, unique snippet of a file. Quote enough of the file in find that it",
    "appears exactly once, copy it character for character, and put the whole replacement in replace.",
    "If you cannot be certain which code to change, or an export's removal leaves a test with nothing",
    "to assert, list it in unresolved with the reason instead of guessing.",
    "",
    JSON_ONLY,
    'Shape: {"summary": "one line", "edits": [{"path": "test/<file>", "find": "", "replace": "", "reason": ""}],',
    '"newTests": [{"path": "test/<file>", "contents": "", "reason": ""}],',
    '"unresolved": [{"path": "", "reason": ""}]}',
    "Every path must be inside the test directory you are told about."
  ].join("\n"),
  model: modelId,
  tools: []
});

/** Both keepers, for a runner's `agents` list. */
export const keeperRoster = (modelId) => [docKeeper(modelId), testMender(modelId)];
