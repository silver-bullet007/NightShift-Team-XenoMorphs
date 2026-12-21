/**
 * The one model provider the whole team shares.
 *
 * Keyless by default: `functionModel` answers every call from the request, so both recipes run with
 * no API key, no network and the same output every time. Name a real model in `OMEGA_LIVE_MODEL`
 * (`<vendor>:<model>`) and set that vendor's key variable to run the same code on a live model.
 *
 * `@future-agi/omega-core/testing` is the package's own keyless-provider module; the reference
 * recipe `examples/cookbook/39-crash-safe-workflow` imports `liveOrScripted` from it the same way.
 */
import { createLiveModel, functionModel, isLive, liveModelName, liveModelSpec } from "@future-agi/omega-core/testing";
import { offlineKeeperReply } from "./keeper/offline-replies.mjs";
import { offlineWatcherReply } from "./watcher/offline-replies.mjs";

/** The provider id the agent specs name in `model`, when the run is keyless. */
export const OFFLINE_MODEL_ID = "nightshift-offline";

/** The last thing the model was asked, as plain text. */
function lastUserText(request) {
  const messages = request.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user") continue;
    return typeof message.content === "string"
      ? message.content
      : (message.content ?? []).map((part) => part.text ?? "").join(" ");
  }
  return "";
}

/** `value` without the sentence punctuation a prompt may end its last fact with. */
function withoutTrailingDots(value) {
  let end = value.length;
  while (end > 0 && value[end - 1] === ".") end -= 1;
  return value.slice(0, end);
}

/**
 * The `key=value; key=value` facts both prompts carry. Every prompt the team sends states its facts
 * that way, so the keyless provider can write a real note instead of echoing the question, and a
 * live model reads the same line just as well.
 */
function facts(text) {
  const found = {};
  for (const pair of text.split(";")) {
    const split = pair.indexOf("=");
    if (split <= 0) continue;
    // The key is the last word before the `=`, so a sentence in front of the first pair is dropped.
    const key = pair.slice(0, split).trim().split(/[\s,]/).pop();
    const value = withoutTrailingDots(pair.slice(split + 1).trim().split(/\s/)[0]);
    if (key !== "" && value !== "") found[key] = value;
  }
  return found;
}

/**
 * The team's model provider.
 *
 * @returns the live provider `OMEGA_LIVE_MODEL` names, else a keyless provider that writes the
 *   handover note from the facts it is given.
 */
export function createModel() {
  const spec = liveModelSpec();
  if (spec !== undefined) return createLiveModel(spec);
  return functionModel({
    id: OFFLINE_MODEL_ID,
    respond: (request) => {
      const text = lastUserText(request);
      // The keepers answer a JSON contract, not prose; `offline-replies.mjs` writes it from the brief.
      const keeper = offlineKeeperReply(text);
      if (keeper !== undefined) return { content: keeper };
      // The watcher's analyst and drafter answer their own two contracts, from the night's logs.
      const watcher = offlineWatcherReply(text);
      if (watcher !== undefined) return { content: watcher };
      const found = facts(text);
      if (found.incident !== undefined) {
        return {
          content:
            `Incident ${found.incident} on ${found.service} was claimed at ${found.severity} `
            + `under claim ${found.claim}. Bridge ${found.bridge} is open with ${found.oncall} on call; `
            + "the day shift takes it from there."
        };
      }
      return {
        content: [
          `- Night ${found.night ?? "tonight"}: the NightShift XenoMorphs held the watch (${found.reason ?? "scheduled"}).`,
          `- Claimed: every incident of schedule ${found.schedule ?? "nightshift-handover"} was claimed and bridged.`,
          "- Day shift: pick up the open bridges and close out the claims."
        ].join("\n")
      };
    }
  });
}

/** The id the run's provider has, for a line that names the model the team ran on. */
export function modelLabel() {
  return isLive() ? (liveModelName() ?? "live") : OFFLINE_MODEL_ID;
}
