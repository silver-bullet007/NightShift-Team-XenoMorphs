/**
 * The runtime and the runner the keeper pipeline executes on.
 *
 * Both the first run and a resume are built here, from one function: a resume needs a runner whose
 * runtime holds the same tools and the same models, because a checkpoint stores data, not code.
 *
 * The runner's `onEvent` does two things at once — it writes the checkpoint before the next step
 * starts, and it appends the step to this run's log. The saver awaits nothing else, so by the time a
 * step begins, both its predecessor's checkpoint and its predecessor's log line are on disk.
 *
 * The keepers are given no memory store on purpose: the baseline in the state directory is their
 * memory, and it is the one record a resume has to agree with.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry } from "@future-agi/omega-core";
import { createCheckpointSaver } from "../lib/checkpoint-store.mjs";
import { createModel } from "../model.mjs";
import { keeperRoster } from "./agents.mjs";
import { createKeeperTools } from "./tools.mjs";

/** The directory this run copies a test file into before it edits it. */
export const backupDirFor = (stateDir, stamp) => join(stateDir, "backups", stamp);

/**
 * Build the keeper runner.
 *
 * @param config the resolved keeper configuration.
 * @param options the run `log`, the run `context` (`at`, `commit`, `backupDir`), an optional `model`
 *   to reuse a provider across runs, and `onEvent` to replace the default saver-and-logger.
 * @returns `{ runner, model, runtime }`.
 */
export function createKeeperRunner(config, { log, context, model = createModel(), onEvent } = {}) {
  mkdirSync(config.stateDir, { recursive: true });
  const tools = new ToolRegistry({ validateInput: true });
  for (const definition of createKeeperTools(config, { log, context })) tools.register(definition);

  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: keeperRoster(model.id),
    onEvent:
      onEvent ??
      createCheckpointSaver(config.stateDir, {
        extra: { logDir: log.dir, startedAt: context.at, backupDir: context.backupDir },
        onSaved: log.recordEvent
      })
  });
  return { runner, model, runtime };
}
