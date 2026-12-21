/**
 * Upload an analysis to this project's SonarQube Cloud project.
 *
 * Two gates, not one. `npm run lint` runs Sonar's own JavaScript rules locally through
 * eslint-plugin-sonarjs, so a change is checked before it is pushed and needs no account. This
 * script is the other half: it sends the analysis to SonarQube Cloud, where the quality gate for
 * the project lives.
 *
 * Everything about *what* to analyse is in `sonar-project.properties`, which the scanner reads by
 * itself. This supplies only the two things that must not be committed — the organization and the
 * token — and fails with a readable message rather than a stack trace when they are missing.
 */
import { existsSync } from "node:fs";
import { scan } from "sonarqube-scanner";

/** The project's local configuration, which is gitignored. */
const ENV_FILE = ".env";

/** SonarQube Cloud. A self-hosted server is named by `SONAR_HOST_URL` instead. */
const DEFAULT_HOST = "https://sonarcloud.io";

/** A variable, trimmed, or undefined when it is unset or blank. */
function setting(name) {
  const value = process.env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/** What the scanner needs, and what of it is missing. */
function scanSettings() {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const token = setting("SONAR_TOKEN");
  const organization = setting("SONAR_ORGANIZATION");
  return {
    token,
    organization,
    serverUrl: setting("SONAR_HOST_URL") ?? DEFAULT_HOST,
    projectKey: setting("SONAR_PROJECT_KEY"),
    missing: [
      ...(token === undefined ? ["SONAR_TOKEN"] : []),
      ...(organization === undefined ? ["SONAR_ORGANIZATION"] : [])
    ]
  };
}

/**
 * `--wait` (or SONAR_QUALITY_GATE_WAIT) makes the scanner wait for the quality gate and exit
 * non-zero when it fails, which is how CI turns "the gate passes on main" into a failing job rather
 * than a green one with a bad gate behind it.
 */
const waitForGate = process.argv.includes("--wait") || setting("SONAR_QUALITY_GATE_WAIT") !== undefined;

const { token, organization, serverUrl, projectKey, missing } = scanSettings();

if (missing.length > 0) {
  console.error(`npm run sonar needs ${missing.join(" and ")}.`);
  console.error(`Copy ${ENV_FILE}.example to ${ENV_FILE} and fill them in, or set them as CI secrets.`);
  console.error("`npm run lint` runs the same Sonar JavaScript rules locally and needs neither.");
  // EX_CONFIG: the run was never attempted, so this is not a failed quality gate.
  process.exit(78);
}

console.log(`sonar: analysing for organization ${organization} at ${serverUrl}`);
if (waitForGate) console.log("sonar: waiting for the quality gate; a failing gate fails this command.");
await scan({
  serverUrl,
  token,
  options: {
    "sonar.organization": organization,
    ...(projectKey === undefined ? {} : { "sonar.projectKey": projectKey }),
    ...(waitForGate ? { "sonar.qualitygate.wait": "true" } : {})
  }
});
