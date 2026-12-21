/**
 * The incident workflow's view of the project's durable checkpoint store.
 *
 * The store itself is `src/lib/checkpoint-store.mjs`, which the keeper pipeline shares: a
 * write-through saver that puts each checkpoint on disk before the next step starts, through a
 * temporary file and a rename, so a kill mid-write leaves the previous checkpoint whole.
 */
import { AgentWorkflowRunner } from "@future-agi/omega-core";
import {
  checkpointFileIn,
  checkpointHistoryFileIn,
  createCheckpointSaver,
  readCheckpoint,
  readCheckpointHistoryIn
} from "../lib/checkpoint-store.mjs";
import { nightScribe } from "../team.mjs";
import { createTeamRuntime } from "../runtime.mjs";

/** The file holding the newest checkpoint of a run directory. */
export const checkpointFile = checkpointFileIn;

/** The file holding every checkpoint phase a run directory has seen, one per line. */
export const checkpointHistoryFile = checkpointHistoryFileIn;

/** A saver for `AgentWorkflowRunner`'s `onEvent`: writes each checkpoint before the next step starts. */
export const checkpointSaver = (dir) => createCheckpointSaver(dir);

/** The newest saved checkpoint of a run directory: `{ workflowRunId, checkpoint }`. */
export const readSavedCheckpoint = readCheckpoint;

/** Every checkpoint a run directory has recorded, in order. */
export const readCheckpointHistory = readCheckpointHistoryIn;

/**
 * A runner over the team's runtime.
 *
 * A resume needs a runner whose runtime holds the same tools and models, because a checkpoint stores
 * data, not code. Building both the first run and the resume through this one function is what keeps
 * them identical.
 */
export function createRunner(dir, { model, signals, bridge, onEvent = checkpointSaver(dir) } = {}) {
  const { runtime, model: provider } = createTeamRuntime(dir, { ...(model ? { model } : {}), signals, bridge });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [nightScribe(provider.id)],
    onEvent
  });
  return { runner, model: provider };
}
