/**
 * The night-incident workflow: four steps, one per superstep.
 *
 *   collect_signals  asks the flaky watch feed. The first call fails, and the step's retry succeeds.
 *   claim_incident   claims the incident. It must never run twice.
 *   open_bridge      opens the bridge. In the crash run this call never returns, and the process is
 *                    killed while it is in flight.
 *   handover         the night scribe writes the note from the facts that survived the crash.
 *
 * After a resume the signal collection and the claim do not run again. The bridge, which was in
 * flight when the process died, is opened a second time under the same idempotency key, because a
 * checkpoint is only taken between supersteps.
 *
 * Follows `examples/cookbook/39-crash-safe-workflow` of github.com/future-agi/omega.
 */
import { agentStep, defineWorkflow, inputStep, outputStep, toolStep } from "@future-agi/omega-core";
import { nightScribe } from "../team.mjs";

/**
 * The workflow graph.
 *
 * With no `edges`, `defineWorkflow` connects the steps in order, so each runs in its own superstep
 * and each gets its own checkpoint. Templates read the run state: `input` is the run's input,
 * `nodes.<id>` a finished step's output. A tool step's output is the tool result
 * (`{ id, name, ok, content }`), which is why the templates read `nodes.claim_incident.content`.
 * A template that is the whole string keeps the value's type, so `"{{input.sinceMinutes}}"` stays a
 * number.
 *
 * @param modelId the id of the registered provider the scribe runs on.
 * @returns the `AgentWorkflow` graph.
 */
export function nightIncidentWorkflow(modelId) {
  return defineWorkflow({
    id: "nightshift-incident",
    name: "NightShift incident handling",
    steps: [
      inputStep(),
      toolStep("collect_signals", "collect_signals", {
        arguments: { service: "{{input.service}}", sinceMinutes: "{{input.sinceMinutes}}" },
        // The feed fails its first call; up to three attempts in all, 20 ms apart.
        retry: { maxAttempts: 3, backoffMs: 20 }
      }),
      toolStep("claim_incident", "claim_incident", {
        arguments: {
          incidentId: "{{input.incidentId}}",
          severity: "{{nodes.collect_signals.content.severity}}"
        }
      }),
      toolStep("open_bridge", "open_bridge", {
        arguments: { incidentId: "{{input.incidentId}}", oncall: "{{input.oncall}}" }
      }),
      agentStep("handover", nightScribe(modelId), {
        input:
          "Write the handover note for the day shift. Facts: "
          + "incident={{input.incidentId}}; service={{input.service}}; "
          + "severity={{nodes.claim_incident.content.severity}}; claim={{nodes.claim_incident.content.claimId}}; "
          + "bridge={{nodes.open_bridge.content.bridgeId}}; oncall={{input.oncall}}"
      }),
      outputStep("final", { inputFrom: "nodes.handover.content" })
    ]
  }).workflow;
}

/** The input one night's incident run takes. */
export const incidentInput = (overrides = {}) => ({
  incidentId: "inc-7001",
  service: "checkout-api",
  sinceMinutes: 30,
  oncall: "ripley",
  ...overrides
});
