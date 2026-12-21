/**
 * The durable checkpoint store every workflow in this project saves its progress to.
 *
 * An `AgentWorkflowRunner` takes an `after_superstep` checkpoint after every superstep, hands it to
 * `onEvent` as a `workflow.checkpointed` event, and awaits the handler before it schedules the next
 * superstep. So a saver that writes synchronously, like this one, is write-through: when a step
 * starts, the checkpoint that says the step before it finished is already on disk, and a process
 * killed at any moment can be restarted from it.
 *
 * Writing a temporary file and renaming it means a kill during a write leaves the previous
 * checkpoint whole. `checkpoints.jsonl` keeps the whole history, so a test (or you) can see every
 * phase a run went through.
 *
 * You own this storage: a checkpoint the saver skips is lost, and a saver that throws fails the run
 * at that checkpoint.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendJsonLine, readJsonLines } from "./jsonl.mjs";

/** The event a runner emits when it has taken a checkpoint. */
export const CHECKPOINTED_EVENT = "workflow.checkpointed";

/** The file holding the newest checkpoint of a state directory. */
export const checkpointFileIn = (dir) => join(dir, "checkpoint.json");

/** The file holding every checkpoint a state directory has seen, one per line. */
export const checkpointHistoryFileIn = (dir) => join(dir, "checkpoints.jsonl");

/** True when `dir` holds a checkpoint a run can be resumed from. */
export const hasCheckpoint = (dir) => existsSync(checkpointFileIn(dir));

/** The newest saved checkpoint of a state directory: `{ workflowRunId, checkpoint, savedAt }`. */
export const readCheckpoint = (dir) => JSON.parse(readFileSync(checkpointFileIn(dir), "utf8"));

/** Every checkpoint a state directory has recorded, in order. */
export const readCheckpointHistoryIn = (dir) => readJsonLines(checkpointHistoryFileIn(dir));

/** Forget a finished run, so the next one starts from its own first step. */
export function clearCheckpoints(dir) {
  rmSync(checkpointFileIn(dir), { force: true });
  rmSync(checkpointHistoryFileIn(dir), { force: true });
}

/**
 * A saver for `AgentWorkflowRunner`'s `onEvent`: writes each checkpoint before the next step starts.
 *
 * @param dir the state directory the checkpoint and its history are written to.
 * @param options `extra` is merged into the saved record, for anything a resume needs besides the
 *   checkpoint itself (this project saves the run's log directory there). `onSaved` is called with
 *   every event after it is on disk, so a caller can log it without registering a second handler.
 * @returns the handler to pass as `onEvent`.
 */
export function createCheckpointSaver(dir, { extra = {}, onSaved } = {}) {
  return (event) => {
    if (event.kind === CHECKPOINTED_EVENT) {
      const record = {
        ...extra,
        workflowRunId: event.workflowRunId,
        savedAt: new Date().toISOString(),
        checkpoint: event.checkpoint
      };
      const target = checkpointFileIn(dir);
      writeFileSync(`${target}.tmp`, JSON.stringify(record));
      renameSync(`${target}.tmp`, target);
      appendJsonLine(checkpointHistoryFileIn(dir), {
        savedAt: record.savedAt,
        phase: event.checkpoint.phase,
        superstep: event.checkpoint.superstep,
        completed: event.checkpoint.completedNodeIds,
        next: event.checkpoint.nextNodeIds
      });
    }
    if (onSaved !== undefined) onSaved(event);
  };
}
