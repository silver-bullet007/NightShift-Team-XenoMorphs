/**
 * The NightShift XenoMorphs: the three agents the team is made of.
 *
 * Each one is a plain `AgentSpec`, so the same object can be handed to an `AgentWorkflowRunner`
 * (the crash-safe workflow's agent step) and to a `DurableRunController` (the nightly scheduled
 * run). `model` is the id of the provider `createModel()` registers.
 */

/** Tool names the team's registry holds. The lead is the only member allowed to call them. */
export const TEAM_TOOL_NAMES = ["collect_signals", "claim_incident", "open_bridge", "publish_handover"];

/**
 * The night lead: the agent the nightly schedule queues. It is offered the team's tools, so a
 * worker in this process (not the CLI's stub worker) can really run them.
 */
export const nightLead = (modelId) => ({
  id: "night-lead",
  name: "NightShift lead",
  instructions: [
    "You are the lead of the NightShift XenoMorphs, an overnight incident team.",
    "Write the night's handover in three short bullet points: what fired, what was claimed, what the",
    "day shift must pick up. Use every number and id you are given exactly as given."
  ].join(" "),
  model: modelId,
  tools: TEAM_TOOL_NAMES,
  memory: "workspace"
});

/**
 * The night watch: triages a signal into an incident. Kept for the roster and for your own runs; the
 * crash-safe workflow does its triage in a tool step instead, so the crash lands on a tool call.
 */
export const nightWatch = (modelId) => ({
  id: "night-watch",
  name: "NightShift watch",
  instructions: [
    "You triage overnight monitoring signals for the NightShift XenoMorphs.",
    "Answer with one line: the severity (sev1, sev2 or sev3) and the one sentence that justifies it."
  ].join(" "),
  model: modelId,
  tools: ["collect_signals"],
  memory: "workspace"
});

/**
 * The night scribe: the workflow's writer step.
 *
 * `tools: []` matters. An agent step whose spec has no `tools` key is offered every tool in the
 * runner's registry when it is the run's only agent, so a writer built that way could call
 * `claim_incident` and claim the incident a second time. With an empty list the runner runs the step
 * under the runtime's strict allowlist, and a call to a tool it was not offered is refused without
 * running.
 */
export const nightScribe = (modelId) => ({
  id: "night-scribe",
  name: "NightShift scribe",
  instructions: [
    "Write a two-sentence handover note for the day shift from the facts you are given.",
    "Use every number and id exactly as given. Invent nothing."
  ].join(" "),
  model: modelId,
  tools: []
});

/** The whole roster, in call order. */
export const teamRoster = (modelId) => [nightWatch(modelId), nightScribe(modelId), nightLead(modelId)];
