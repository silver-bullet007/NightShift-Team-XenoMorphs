/**
 * The team's tools. Every one appends a line to `effects.jsonl` in the run directory before it
 * answers, so a test can count how often each external system was really called across a crash and a
 * resume. The call-shaped options (`signals`, `bridge`) let one process stage a flaky feed or a
 * bridge that never answers.
 *
 * Mirrors the tool set of the reference recipe `examples/cookbook/39-crash-safe-workflow`:
 * one flaky step that retries, one step that must never run twice, one step that is in flight when
 * the process dies, and one step that publishes the result.
 */
import { join } from "node:path";
import { tool } from "@future-agi/omega-core";
import { appendJsonLine, readJsonLines } from "./lib/jsonl.mjs";

/** Where every external call of a run directory is journalled. */
export const effectsFile = (dir) => join(dir, "effects.jsonl");

/** Every external call made in this run directory so far. */
export const readEffects = (dir) => readJsonLines(effectsFile(dir));

/**
 * Build the team's four tools against one run directory.
 *
 * @param dir the run directory the effects journal lives in.
 * @param options `signals`: `"flaky"` (the default) fails the first collection once, `"up"` always
 *   answers, `"down"` always fails. `bridge`: `"accepts"` (the default) answers, `"hangs"` never
 *   returns, which is where the crash run is killed.
 * @returns the tool definitions, ready for `ToolRegistry.register`.
 */
export function createTeamTools(dir, { signals = "flaky", bridge = "accepts" } = {}) {
  const collectSignals = tool({
    name: "collect_signals",
    description: "Collect tonight's monitoring signals for one service from the watch feed.",
    inputSchema: { service: "string", sinceMinutes: "integer" },
    execute: async ({ service, sinceMinutes }) => {
      const calls = readEffects(dir).filter((entry) => entry.system === "watch-feed").length;
      appendJsonLine(effectsFile(dir), { system: "watch-feed", op: "collect", service, sinceMinutes });
      // The feed is flaky: its first call of a run fails, and the step's retry succeeds.
      if (signals === "down" || (signals === "flaky" && calls === 0)) {
        throw new Error("watch feed answered 503 Service Unavailable");
      }
      return { service, sinceMinutes, signals: 3, severity: "sev2" };
    }
  });

  const claimIncident = tool({
    name: "claim_incident",
    description: "Claim an incident for the night shift, so no other team picks it up.",
    inputSchema: { incidentId: "string", severity: "string" },
    execute: async ({ incidentId, severity }) => {
      // The step that must never run twice: its checkpoint is on disk before the next step starts.
      appendJsonLine(effectsFile(dir), { system: "incident-tracker", op: "claim", incidentId, severity });
      return { incidentId, severity, claimId: `clm_${incidentId}`, claimedBy: "night-shift-xenomorphs" };
    }
  });

  const openBridge = tool({
    name: "open_bridge",
    description: "Open the incident bridge and page the on-call engineer onto it.",
    inputSchema: { incidentId: "string", oncall: "string" },
    execute: async ({ incidentId, oncall }) => {
      // An idempotency key derived from the incident lets a real paging API spot a repeated open.
      appendJsonLine(effectsFile(dir), {
        system: "bridge",
        op: "open",
        incidentId,
        oncall,
        idempotencyKey: `bridge-${incidentId}`
      });
      if (bridge === "hangs") await new Promise(() => setInterval(() => {}, 1_000));
      return { incidentId, oncall, bridgeId: `brg_${incidentId}`, joinUrl: `bridge://${incidentId}` };
    }
  });

  const publishHandover = tool({
    name: "publish_handover",
    description: "Publish the written handover note to the day shift's channel.",
    inputSchema: { incidentId: "string", note: "string" },
    execute: async ({ incidentId, note }) => {
      appendJsonLine(effectsFile(dir), { system: "handover-channel", op: "publish", incidentId });
      return { incidentId, published: true, note };
    }
  });

  return [collectSignals, claimIncident, openBridge, publishHandover];
}
