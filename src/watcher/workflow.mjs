/**
 * The incident watcher's pipeline: nine steps, one per superstep.
 *
 *   scan_logs        the failures in the night's logs that have not been triaged yet
 *   triage_brief     the analyst reads them and writes the note
 *   write_note       the note is written into a new incident folder
 *   fix_brief        the drafter reads the note and the suspect files, and drafts the change
 *   stage_fix        the draft is staged under `proposed/`, inside the directories a fix may touch
 *   check_fix        Sonar's JavaScript rules are run over the staged draft
 *   await_approval   the verdict is written, and the incident is left for a person
 *   commit_seen      the triaged signals are recorded, last of all
 *
 * With no `edges`, `defineWorkflow` connects the steps in order, so each runs in its own superstep
 * and each gets its own checkpoint: a process killed anywhere restarts at the step it was in, with
 * every earlier step's output restored.
 *
 * `commit_seen` is last for the same reason the keepers commit their baseline last — a pass that
 * dies before it finishes sees the same failures again, rather than marking an incident triaged that
 * nobody was ever told about.
 */
import { agentStep, defineWorkflow, inputStep, outputStep, toolStep } from "@future-agi/omega-core";
import { FIX_TASK, NOTE_TASK, fixDrafter, incidentAnalyst } from "./agents.mjs";

/** The workflow's id, which a checkpoint is matched against on resume. */
export const WATCHER_WORKFLOW_ID = "overnight-incident-watcher";

/** Every step id, in order, so a caller can report progress against the whole pipeline. */
export const WATCHER_STEPS = Object.freeze([
  "input",
  "scan_logs",
  "triage_brief",
  "write_note",
  "fix_brief",
  "stage_fix",
  "check_fix",
  "await_approval",
  "commit_seen",
  "final"
]);

/**
 * The pipeline graph.
 *
 * @param modelId the id of the registered provider both watcher agents run on.
 * @returns the `AgentWorkflow`.
 */
export function watcherWorkflow(modelId) {
  return defineWorkflow({
    id: WATCHER_WORKFLOW_ID,
    name: "Overnight incident watcher",
    steps: [
      inputStep(),
      toolStep("scan_logs", "scan_logs", { arguments: {} }),
      agentStep("triage_brief", incidentAnalyst(modelId), {
        input: `task=${NOTE_TASK}\n{{nodes.scan_logs.content.brief}}`
      }),
      toolStep("write_note", "write_incident_note", {
        arguments: { note: "{{nodes.triage_brief.content}}", signals: "{{nodes.scan_logs.content.signals}}" }
      }),
      agentStep("fix_brief", fixDrafter(modelId), {
        input: `task=${FIX_TASK}\n{{nodes.write_note.content.brief}}`
      }),
      toolStep("stage_fix", "stage_fix", {
        arguments: { draft: "{{nodes.fix_brief.content}}", incident: "{{nodes.write_note.content.incident}}" }
      }),
      toolStep("check_fix", "check_fix", {
        arguments: { incident: "{{nodes.write_note.content.incident}}", drafts: "{{nodes.stage_fix.content.drafts}}" }
      }),
      toolStep("await_approval", "await_approval", {
        arguments: {
          incident: "{{nodes.write_note.content.incident}}",
          note: "{{nodes.write_note.content.note}}",
          draft: "{{nodes.stage_fix.content}}",
          check: "{{nodes.check_fix.content}}"
        }
      }),
      toolStep("commit_seen", "commit_seen", {
        arguments: { ids: "{{nodes.scan_logs.content.ids}}" }
      }),
      outputStep("final", { inputFrom: "nodes.await_approval.content" })
    ]
  }).workflow;
}
