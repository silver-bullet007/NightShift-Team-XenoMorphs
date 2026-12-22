/**
 * Reading a command line that mixes positional words with `--flag value` pairs.
 *
 * The naive reading — "anything not starting with `--` is a positional" — is wrong the moment a
 * flag takes a value, because the value does not start with `--` either. `--hours 6` then reads as
 * a positional `6`, and a command line like `--hours 6 --interval 300` silently becomes the command
 * `6` and the directory `300`. That failure is quiet and confusing, so the flags that take a value
 * are named explicitly here and their values are skipped.
 */

/** The value of `--name`, or undefined when the flag is absent. */
export function flagValue(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
}

/** The value of `--name` as a positive number, or `fallback` when it is absent or not one. */
export function numberFlag(argv, name, fallback) {
  const parsed = Number.parseFloat(flagValue(argv, name) ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * The positional words of a command line.
 *
 * @param argv the arguments, without the executable and script.
 * @param valueFlags the flag names that take a value, without their `--`, whose values are skipped.
 * @returns the positionals, in order.
 */
export function positionals(argv, valueFlags = []) {
  const found = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      found.push(arg);
      continue;
    }
    // `--flag value` hides its value from the positionals; `--flag=value` carries it already.
    if (valueFlags.includes(arg.slice(2))) index += 1;
  }
  return found;
}
