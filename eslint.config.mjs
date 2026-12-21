/**
 * The SonarQube gate, runnable without a SonarQube server.
 *
 * `eslint-plugin-sonarjs` is SonarSource's own package: the rules it runs here are the same
 * JavaScript rule implementations the server runs, so `npm run lint` catches what an analysis would
 * flag — cognitive complexity, duplicated literals, identical branches, unused assignments — before
 * anything is pushed. `sonar-project.properties` is what the server itself reads.
 */
import sonarjs from "eslint-plugin-sonarjs";

export default [
  {
    // Dependencies, the pages the doc-keeper writes, the fixes the watcher staged for review, and
    // one run's logs and saved state: none of it is source of ours. The same list is
    // `sonar.exclusions` in sonar-project.properties.
    ignores: ["node_modules/**", "docs/**", "runs/**", "incidents/**", ".nightshift/**", "coverage/**"]
  },
  sonarjs.configs.recommended,
  {
    files: ["src/**/*.mjs", "test/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module"
    }
  }
];
