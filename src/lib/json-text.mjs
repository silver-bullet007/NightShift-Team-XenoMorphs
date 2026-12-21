/**
 * Reading JSON out of text a model wrote.
 *
 * An agent step answers with content, not with a parsed object, and a model often wraps its JSON in
 * a ``` fence or a sentence. This takes the outermost `{ ... }` of the answer and parses it, and
 * throws a message that names the step when there is nothing to parse — a failure the pipeline
 * records and a resume can retry, rather than a half-applied edit.
 */

/** The outermost `{ ... }` of `text`, or undefined when it holds none. */
export function jsonSlice(text) {
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open === -1 || close <= open) return undefined;
  return text.slice(open, close + 1);
}

/**
 * Parse the JSON object an agent answered with.
 *
 * @param text the agent's answer.
 * @param label what the answer was for, named in the error.
 * @returns the parsed object.
 * @throws Error when the answer holds no JSON object, or one that does not parse.
 */
export function parseAgentJson(text, label) {
  const slice = jsonSlice(String(text ?? ""));
  if (slice === undefined) throw new Error(`${label} did not answer with a JSON object`);
  try {
    return JSON.parse(slice);
  } catch (error) {
    throw new Error(`${label} answered with JSON that does not parse: ${error.message}`);
  }
}
