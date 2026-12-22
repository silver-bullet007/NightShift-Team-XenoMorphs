/**
 * What reading a command line must get right: a flag's value is not a positional.
 *
 * This is a regression. `npm run night:unattended -- --kill-after 150` read `150` as the directory
 * to watch and stopped with "150 is not here", and `live-plug-demo --hours 0.5` read `0.5` as the
 * command and exited 64. Both were a command line filtered with `!arg.startsWith("--")`, which
 * cannot tell a flag's value from a word meant for the program.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { flagValue, numberFlag, positionals } from "../src/lib/cli-args.mjs";

/** The flags the night shift's commands take a value for. */
const VALUE_FLAGS = ["hours", "interval", "kill-after", "restart-after", "transcript"];

describe("the positional words of a command line", () => {
  it("skips the value of a flag that takes one", () => {
    assert.deepEqual(positionals(["--hours", "6", "--interval", "300"], VALUE_FLAGS), []);
  });

  it("keeps the words meant for the program, in order", () => {
    assert.deepEqual(positionals(["run", "sample-app", "--hours", "6"], VALUE_FLAGS), ["run", "sample-app"]);
  });

  it("finds a word that follows a flag and its value", () => {
    assert.deepEqual(positionals(["--hours", "6", "report", "sample-app"], VALUE_FLAGS), ["report", "sample-app"]);
  });

  it("does not skip after a flag that takes no value", () => {
    assert.deepEqual(positionals(["--traffic", "run", "--no-commit", "dir"], VALUE_FLAGS), ["run", "dir"]);
  });

  it("would have been fooled without the list, which is the bug this pins", () => {
    assert.deepEqual(positionals(["--kill-after", "150"], []), ["150"], "no list: the value reads as a word");
    assert.deepEqual(positionals(["--kill-after", "150"], VALUE_FLAGS), [], "with the list: it does not");
  });

  it("leaves a trailing flag with no value alone", () => {
    assert.deepEqual(positionals(["run", "--hours"], VALUE_FLAGS), ["run"]);
  });
});

describe("reading one flag's value", () => {
  it("gives the word after the flag", () => {
    assert.equal(flagValue(["--interval", "600"], "interval"), "600");
    assert.equal(flagValue(["--interval", "600"], "hours"), undefined);
  });

  it("falls back when a number is absent, blank or not positive", () => {
    assert.equal(numberFlag([], "hours", 6), 6);
    assert.equal(numberFlag(["--hours", "nonsense"], "hours", 6), 6);
    assert.equal(numberFlag(["--hours", "-2"], "hours", 6), 6);
    assert.equal(numberFlag(["--hours", "0.5"], "hours", 6), 0.5);
  });
});
