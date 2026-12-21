/**
 * The SonarQube check a drafted fix has to survive before anybody is asked to approve it.
 *
 * It runs the same gate the project runs: `eslint-plugin-sonarjs` is SonarSource's own package, so
 * the rules here are the JavaScript rule implementations the server runs. The draft is checked as
 * the *file it would become* — `lintText` is given the repository path the staged file would land
 * at — so the configuration that applies to `src/` or `test/` is the configuration it is judged by,
 * not whatever applies to the `incidents/` folder it is sitting in.
 *
 * Checking the text rather than a committed file is what makes this a morning review and not a
 * revert: a draft that trips a Sonar rule at 03:00 is reported as failed in `review.md`, and the
 * repository never saw it.
 */

/** What a check can conclude. */
export const CHECK_STATUS = Object.freeze({
  passed: "passed",
  failed: "failed",
  noCode: "no_code",
  skipped: "skipped"
});

/** How many rule violations one review quotes before it stops listing them. */
const MAX_PROBLEMS = 20;

/** ESLint's own severities. */
const ERROR = 2;

/** One ESLint message, as a review line. */
const problemOf = (path, message) => ({
  path,
  line: message.line ?? 0,
  ruleId: message.ruleId,
  severity: message.severity === ERROR ? "error" : "warning",
  message: message.message
});

/**
 * Load the project's ESLint. It is a dev dependency, so a production install does not have it: that
 * is reported as a skipped check rather than failing the pass, because the draft is still only a
 * proposal and the verdict says plainly that nobody checked it.
 */
async function loadEslint(root) {
  try {
    const { ESLint } = await import("eslint");
    return { eslint: new ESLint({ cwd: root }) };
  } catch (error) {
    return { reason: `eslint is not installed here (${error.message})` };
  }
}

/**
 * Run Sonar's JavaScript rules over every staged file of a draft.
 *
 * @param options `root` is the repository ESLint resolves its configuration from, and `files` are
 *   the staged drafts as `{ path, target, text }` — the repository path, the absolute path the file
 *   would land at, and its drafted contents.
 * @returns `{ status, files, problems, errors, warnings, reason }`.
 */
export async function checkDraft({ root, files }) {
  const empty = { files: [], problems: [], errors: 0, warnings: 0 };
  if (files.length === 0) {
    return { ...empty, status: CHECK_STATUS.noCode, reason: "the draft staged no code to check" };
  }

  const { eslint, reason } = await loadEslint(root);
  if (eslint === undefined) return { ...empty, status: CHECK_STATUS.skipped, reason };

  const checked = [];
  const problems = [];
  for (const file of files) {
    let results;
    try {
      results = await eslint.lintText(file.text, { filePath: file.target, warnIgnored: false });
    } catch (error) {
      return { ...empty, status: CHECK_STATUS.skipped, reason: `eslint could not check the draft: ${error.message}` };
    }
    const messages = results.flatMap((result) => result.messages);
    checked.push({
      path: file.path,
      errors: messages.filter((message) => message.severity === ERROR).length,
      warnings: messages.filter((message) => message.severity !== ERROR).length
    });
    problems.push(...messages.map((message) => problemOf(file.path, message)));
  }

  const errors = checked.reduce((total, file) => total + file.errors, 0);
  const warnings = checked.reduce((total, file) => total + file.warnings, 0);
  return {
    status: errors === 0 ? CHECK_STATUS.passed : CHECK_STATUS.failed,
    files: checked,
    problems: problems.slice(0, MAX_PROBLEMS),
    errors,
    warnings
  };
}
