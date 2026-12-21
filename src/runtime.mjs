/**
 * One place that wires the team: its tools, its model provider and its memory store into an
 * `OmegaRuntime`. Both recipes build their runner or controller from this, so a resumed workflow and
 * a drained nightly run see exactly the same tools and models — which is what `resume` and a
 * cross-process worker require.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OmegaRuntime, ProviderRegistry, ToolRegistry } from "@future-agi/omega-core";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { createModel } from "./model.mjs";
import { createTeamTools } from "./tools.mjs";

/** The team's working directory inside a project: checkpoints, run store, memory and effects. */
export const STATE_DIR = ".nightshift";

/** Create the state directory of a project and return it. */
export function ensureStateDir(projectDir) {
  const dir = join(projectDir, STATE_DIR);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Give the team its own store key, in its own directory.
 *
 * A durable run store is encrypted at rest. By default the key is `store.key` in the Omega home
 * (`$OMEGA_HOME`, else `~/.omega`), created on first use through a hard link — which a read-only
 * home, or a host that refuses `link(2)`, cannot do. So the team keeps its own key beside its own
 * state and passes it as `OMEGA_STORE_KEY`: the store stays encrypted, and nothing is written
 * outside the project.
 *
 * Set `OMEGA_STORE_KEY` (32 random bytes as base64) or `OMEGA_HOME` yourself and this leaves both
 * alone, so a real deployment can keep its key in a secret manager instead.
 *
 * The key file is the project's secret: `.nightshift/` is in `.gitignore`, keep it that way.
 */
export function useTeamStoreKey(dir) {
  if (process.env.OMEGA_STORE_KEY !== undefined || process.env.OMEGA_HOME !== undefined) {
    return process.env.OMEGA_STORE_KEY;
  }
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "store.key");
  try {
    writeFileSync(file, `${randomBytes(32).toString("base64")}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    // Another process of this team created it first; its key is the one to use.
    if (error.code !== "EEXIST") throw error;
  }
  process.env.OMEGA_STORE_KEY = readFileSync(file, "utf8").trim();
  return process.env.OMEGA_STORE_KEY;
}

/**
 * Build the runtime the whole team runs on.
 *
 * @param dir the run directory: the effects journal and the memory file live here.
 * @param options `model` to reuse a provider across runners, plus the `signals` and `bridge` tool
 *   options of {@link createTeamTools}.
 * @returns `{ runtime, model, memory }`.
 */
export function createTeamRuntime(dir, { model = createModel(), signals, bridge } = {}) {
  useTeamStoreKey(dir);
  const tools = new ToolRegistry({ validateInput: true });
  for (const definition of createTeamTools(dir, { signals, bridge })) tools.register(definition);

  const memory = new FileMemoryStore(join(dir, "memory.json"));
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(model),
    memory
  });
  return { runtime, model, memory };
}
