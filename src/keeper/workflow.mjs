/**
 * The keeper pipeline: eight steps, one per superstep.
 *
 *   scan_changes         what arrived since the keepers last caught up, and what changed in it
 *   doc_brief            the doc-keeper reads the report and writes the pages, plus `apiChanges`
 *   apply_doc_updates    the pages are written inside the docs directory
 *   find_affected_tests  the unit tests that mention the changed names
 *   test_brief           the test-mender decides which test code the change forces to change
 *   apply_test_updates   the edits are checked and applied inside the test directory
 *   commit_baseline      the run records what it caught up with, last of all
 *
 * With no `edges`, `defineWorkflow` connects the steps in order, so each runs in its own superstep
 * and each gets its own checkpoint: a process killed anywhere in the pipeline restarts at the step
 * it was in, with every earlier step's output restored.
 *
 * The hand-off between the two agents is the `apiChanges` the doc-keeper produced: it is an argument
 * to `find_affected_tests`, which puts it in front of the test-mender together with the tests. A
 * template that is the whole string keeps the value's type, so the array arrives as an array.
 */
import { agentStep, defineWorkflow, inputStep, outputStep, toolStep } from "@future-agi/omega-core";
import { DOC_TASK, TEST_TASK, docKeeper, testMender } from "./agents.mjs";

/** The workflow's id, which a checkpoint is matched against on resume. */
export const KEEPER_WORKFLOW_ID = "docs-and-tests-keeper";

/** Every step id, in order, so a caller can report progress against the whole pipeline. */
export const KEEPER_STEPS = Object.freeze([
  "input",
  "scan_changes",
  "doc_brief",
  "apply_doc_updates",
  "find_affected_tests",
  "test_brief",
  "apply_test_updates",
  "commit_baseline",
  "final"
]);

/**
 * The pipeline graph.
 *
 * @param modelId the id of the registered provider both keepers run on.
 * @returns the `AgentWorkflow`.
 */
export function keeperWorkflow(modelId) {
  return defineWorkflow({
    id: KEEPER_WORKFLOW_ID,
    name: "Documentation and unit test keeper",
    steps: [
      inputStep(),
      // An explicit empty argument map: a tool step without one passes the run's input to the tool,
      // and `scan_changes` takes no arguments at all.
      toolStep("scan_changes", "scan_changes", { arguments: {} }),
      agentStep("doc_brief", docKeeper(modelId), {
        input: `task=${DOC_TASK}\n{{nodes.scan_changes.content.brief}}`
      }),
      toolStep("apply_doc_updates", "apply_doc_updates", {
        arguments: { brief: "{{nodes.doc_brief.content}}" }
      }),
      toolStep("find_affected_tests", "find_affected_tests", {
        arguments: {
          names: "{{nodes.scan_changes.content.changedNames}}",
          apiChanges: "{{nodes.apply_doc_updates.content.apiChanges}}"
        }
      }),
      agentStep("test_brief", testMender(modelId), {
        input: `task=${TEST_TASK}\n{{nodes.find_affected_tests.content.brief}}`
      }),
      toolStep("apply_test_updates", "apply_test_updates", {
        arguments: { brief: "{{nodes.test_brief.content}}" }
      }),
      toolStep("commit_baseline", "commit_baseline", {
        arguments: { scan: "{{nodes.scan_changes.content}}" }
      }),
      outputStep("final", { inputFrom: "nodes.apply_test_updates.content" })
    ]
  }).workflow;
}
