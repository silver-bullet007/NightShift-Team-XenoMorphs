# NightShift XenoMorphs

**Two agents that keep a codebase's documentation and its unit tests in step with the code —
overnight, on everything the day pushed.**

Developers push all day. After the night hour one pass picks up everything that landed since the
keepers last caught up, writes the pages a new engineer reads first, and mends the unit tests the
day's changes broke. The pass checkpoints itself to disk, so a machine that dies halfway carries on
from the step it died in, and every step it takes is written, timestamped, to a folder under
`runs/`.

The same repository also holds the **night shift**: an incident workflow that survives being killed
mid-call, and a nightly handover digest. It is where the durability patterns here came from; see
[The night shift](#the-night-shift) below.

```
       day                                   night hour                       next morning
  ─────────────────────────────────────────────▶ │ ────────────────────────────────▶
  push  push   push      push                     │  scan → doc-keeper → docs
                                                  │       → test-mender → tests
                                                  │       → baseline
                                                  │  runs/20261221T020007Z__night-…/
```

---

## The two agents

| agent | what it decides |
| --- | --- |
| **`doc-keeper`** | What a newcomer needs to be told about each changed module, and — in `apiChanges` — what each change means for the code that calls it. |
| **`test-mender`** | Which unit test code that change *forces* to change: a renamed field, a dropped field, a moved parameter list, an export that is gone. |

They are plain Omega `AgentSpec`s (`src/keeper/agents.mjs`) run as agent steps of one
`AgentWorkflowRunner` graph, and the hand-off between them is the point: the first establishes what
the change *is*, the second acts on it. The doc-keeper's `apiChanges` list is passed as an argument
to the step that finds the affected tests, which puts it in front of the test-mender together with
the test sources.

Both specs carry `tools: []`. An agent step whose spec has no `tools` key is offered every tool in
the runner's registry when it is the run's only agent — which would let a writer call
`apply_test_updates` itself, with arguments nobody validated. With an empty list the runner runs the
step under the runtime's strict tool allowlist, so a call to a tool the agent was not offered is
refused without running. **Every write goes through a pipeline tool step that checks it first**: the
path must resolve inside the docs or test directory, and an edit's `find` snippet must appear in its
file exactly once, or the edit is refused and reported rather than applied approximately.

### What the test-mender will and will not do

It changes a test only where the change to the code requires it, and it never weakens or deletes an
assertion to make a test pass. A change it cannot be certain about — a parameter list that moved, an
export that leaves a test with nothing to assert — is reported as **unresolved**, with the reason,
for a person to decide. Every file it edits is copied into `.nightshift/keeper/backups/<run>/`
first, so one copy puts the old tests back.

---

## Setup

**Requirements.** Node 22.12 or newer (`npm run sonar` needs it; everything else runs on 20.11+).
No API key and no network are needed: with no model named, both agents answer through a
deterministic keyless stand-in, so you can see the whole pipeline work before you spend anything.

```bash
git clone https://github.com/silver-bullet007/NightShift-Team-XenoMorphs.git
cd NightShift-Team-XenoMorphs
npm install
```

**1. Configure (optional).** Every value has a working default.

```bash
cp .env.example .env     # then edit; .env is gitignored
```

**2. Anchor the schedule.** This writes `keeper.schedule.json`, the cron job's memory, set to the
last night hour that has already passed — so the first tick reports `not_due` and no past day is
replayed. It refuses to overwrite an existing schedule, so it can never reset a running job.

```bash
node src/keeper/overnight.mjs init .
```

**3. See what tonight would do**, without running it:

```bash
node src/keeper/overnight.mjs status .
```

**4. Hand the day over.** Either wait for cron, or hand it over on demand:

```bash
node src/keeper/overnight.mjs handover .   # run now, whatever the hour says
```

**5. Put it on a timer.** Omega does not call anything on a clock: cron, a systemd timer or your
platform's scheduler does. Tick every 15 minutes, so a missed night hour is picked up by the next
tick and a pass that died is finished promptly:

```cron
*/15 * * * * cd /path/to/NightShift-Team-XenoMorphs && node src/keeper/overnight.mjs tick . >> runs/cron.log 2>&1
```

The tick exits `0` when the night was kept or was not due, and `2` when the pass failed — so your
scheduler's own alerting sees a bad night.

### Running it on a real model

Keyless is the default. To run the same prompts on a real model, name it and set that vendor's key:

```bash
OMEGA_LIVE_MODEL=openai:gpt-4o-mini OPENAI_API_KEY=... node src/keeper/overnight.mjs handover .
```

> **Caution.** A live run calls the model you name and bills that vendor's account. The keyless
> stand-in writes real documentation pages from the change report and makes the test edits a program
> can be certain of (a field rename, swapped on the one line that names it); a live model does the
> reasoning it cannot, and reports the rest as unresolved either way.

### Watching another repository

One installation can keep a *different* checkout up to date — point `KEEPER_TARGET_DIR` at it, or
pass the directory as the last argument:

```bash
node src/keeper/overnight.mjs tick /path/to/other-repo
```

---

## How one night works

Eight steps, one per superstep, each with its own checkpoint (`src/keeper/workflow.mjs`):

| step | what happens |
| --- | --- |
| `scan_changes` | What arrived since the keepers last caught up, and what changed about it. |
| `doc_brief` | **doc-keeper** reads the report and decides the pages plus `apiChanges`. |
| `apply_doc_updates` | The pages are written, inside the docs directory. |
| `find_affected_tests` | The unit tests that mention the changed names. |
| `test_brief` | **test-mender** decides which test code the change forces to change. |
| `apply_test_updates` | The edits are checked and applied, inside the test directory. |
| `commit_baseline` | The pass records what it caught up with — last of all. |

### What counts as a change

The baseline is a content fingerprint of every source file, in
`.nightshift/keeper/baseline.json`. A pass compares the tree against it, so a push, a merge, a
rebase or a plain editor save all register, and nothing depends on `git` being on the `PATH`. When
the checkout *is* a Git repository its commit and branch are read straight out of `.git` and stamped
on every page the pass writes.

On top of that, `src/keeper/symbols.mjs` reads what each module *offers* — its exported functions,
constants and classes, the parameters each takes, and the field names of the object literals that
describe data (an Omega tool's `inputSchema`, a frozen defaults object). Comparing that against the
baseline is what distinguishes a comment edit from the kind of change a unit test cannot survive:

`new_module` · `exports_added` · `exports_removed` · `params` · `fields_added` · `fields_removed` ·
`fields_renamed`

One key gone and one key arrived in the same map is reported as a **rename**, because that is the
change a test can be mended for exactly.

### Picking a killed pass back up

The runner takes a checkpoint after every superstep, hands it to the saver as a
`workflow.checkpointed` event, and *awaits the saver* before scheduling the next step. The saver
writes synchronously through a temporary file and a rename, so a kill mid-write leaves the previous
checkpoint whole, and when a step starts, the checkpoint saying its predecessor finished is already
on disk.

Three properties follow, and the test suite asserts each of them:

- **A night runs once.** The epoch id is named for the time the pass was *due*, not for `now`, so
  every tick inside one night names the same night; `lastRunAt` moves forward only once the pass has
  finished.
- **A night is never lost.** A pass that is killed or fails leaves its checkpoint and leaves
  `lastRunAt` where it was. The next tick finishes *that* pass before it considers tonight — even a
  tick that is not due, because the night's work is still undone. `commit_baseline` runs last, so a
  killed pass sees exactly the same changes again.
- **A night is never doubled.** Nights the host was down for collapse into one pass rather than
  replaying one night per tick: the work is whatever changed since the baseline, and running it
  twice would find nothing the second time.

```bash
node src/keeper/overnight.mjs status .   # .pending shows the step a resume will start at
```

### The log under `runs/`

Every pass gets its own folder, named for the instant it started and the night it is for —
`runs/20261221T020007Z__night-20261221T020000Z/` — holding:

| file | what it is |
| --- | --- |
| `run.log` | one timestamped line per step, for a person |
| `steps.jsonl` | the same timeline as JSON, for a tool |

A resume **appends to the folder of the pass it continues**, so one folder is the whole story of one
night, the interruption included. `runs/last-run.json` always points at the newest folder.

```
[2026-12-21T02:00:07.411Z] run.started root=/srv/app pending=6 model=openai:gpt-4o-mini apply=true commit=1f3c9ab branch=main
[2026-12-21T02:00:07.580Z] workflow.step.started scan_changes superstep=1
[2026-12-21T02:00:07.636Z] scan_changes scan_changes added=2 modified=4 removed=0 changes=9 commit=1f3c9ab
[2026-12-21T02:00:09.004Z] workflow.checkpointed superstep=2
[2026-12-21T02:00:09.233Z] apply_doc_updates apply_doc_updates pages=7 refused=0 applied=true
[2026-12-21T02:00:11.870Z] apply_test_updates apply_test_updates applied=2 created=0 rejected=0 unresolved=1 write=true
[2026-12-21T02:00:11.925Z] run.finished status=succeeded steps=9
```

---

## SonarQube

Two gates, because they catch different things at different moments.

**Locally, before a push** — `eslint-plugin-sonarjs` is SonarSource's own package, so these are the
same JavaScript rule implementations the server runs:

```bash
npm run lint          # Sonar's JS rules, no account needed
npm run check         # lint, then the whole test suite
```

**To SonarQube Cloud**, where the project's quality gate lives:

```bash
# 1. Create the project at https://sonarcloud.io; note its organization slug.
# 2. Put SONAR_ORGANIZATION and SONAR_TOKEN in .env, or in your CI secrets.
npm run sonar
```

`sonar-project.properties` says *what* to analyse (`src` as sources, `test` as tests; `docs/`,
`runs/` and `.nightshift/` excluded, since the first is written by the doc-keeper and the other two
are one pass's logs and state). The organization and the token are secrets and are deliberately not
in it: `scripts/sonar.mjs` reads them from the environment and exits `78` with a readable message
when they are absent, so a missing token never looks like a failed quality gate.

---

## Configuration

Every value is optional and read from `.env` (see `.env.example` for the annotated list).

| variable | default | what it does |
| --- | --- | --- |
| `KEEPER_TARGET_DIR` | the working directory | the checkout the keepers watch |
| `KEEPER_SOURCE_DIR` / `KEEPER_TEST_DIR` / `KEEPER_DOCS_DIR` | `src` / `test` / `docs` | where they read and write |
| `KEEPER_RUNS_DIR` / `KEEPER_STATE_DIR` | `runs` / `.nightshift/keeper` | logs, and saved progress |
| `KEEPER_NIGHT_HOUR` | `2` | the UTC hour the day counts as over |
| `KEEPER_APPLY` | `1` | `0` reports the pages and edits it *would* make, writes none, and records no catch-up — so a later pass with writing on still does the work |
| `KEEPER_MAX_FILES` | `25` | the most changed files one pass takes on; the rest wait |
| `OMEGA_LIVE_MODEL` | unset (keyless) | `<vendor>:<model>` to run on a real model |

A dry run is the way to see what a night would do to a repository you have not trusted it with yet:

```bash
KEEPER_APPLY=0 node src/keeper/overnight.mjs handover .
```

## State and secrets

Everything the keepers and the night shift keep lives under `.nightshift/`, which `.gitignore`
excludes:

| file | what it is |
| --- | --- |
| `keeper/baseline.json` | the fingerprints and module summaries of the last caught-up state |
| `keeper/checkpoint.json`, `keeper/checkpoints.jsonl` | the newest saved step, and the history |
| `keeper/backups/<run>/` | the test files a pass replaced, before it replaced them |
| `store.key` | the key the night shift's durable run store is encrypted with — **a secret** |
| `runs.jsonl`, `memory.json` | the night shift's run store and shared memory |

`keeper.schedule.json` and `nightshift.schedule.json` are gitignored too: a schedule file is the
cron job's memory, and its `lastRunAt` belongs to the host it runs on, not to the repository.

## Layout

```
src/
  index.mjs                 everything as a module, and `npm start`
  model.mjs                 one provider: keyless by default, live via OMEGA_LIVE_MODEL
  keeper/
    agents.mjs              the two agents and the contract each answers with
    workflow.mjs            the eight-step graph they run in
    runner.mjs              the runtime, and the saver that logs while it checkpoints
    run.mjs                 one pass, its resume, and its status
    overnight.mjs           the nightly schedule, the tick and the hand-over
    changes.mjs             what changed since the baseline
    symbols.mjs             what a module offers, and what changed about it
    docs.mjs                where a page goes and what frames it
    mend-tests.mjs          checking and applying the test edits
    journal.mjs             the timestamped log under runs/
    offline-replies.mjs     the keyless stand-in for both agents
    config.mjs, paths.mjs   configuration, and where a write is allowed to land
  lib/
    checkpoint-store.mjs    the write-through checkpoint store both pipelines share
    json-text.mjs, jsonl.mjs
  crash-safe/, nightly/     the night shift (below)
scripts/sonar.mjs           the SonarQube Cloud upload
test/
  keeper.test.mjs           a field rename reaching docs and tests; the log; a SIGKILLed pass
  overnight.test.mjs        a day of pushes; missed nights; a night left unfinished
  crash-safe.test.mjs, nightly.test.mjs
```

---

## The night shift

The same repository holds the incident team the durability patterns here came from.

```bash
npm run crash-safe                  # kill a workflow mid-call and resume it
node src/nightly/tick.mjs init .     # the handover digest's own schedule
node src/nightly/tick.mjs tick .
```

`npm run crash-safe` runs a four-step incident workflow in a child process, kills that child with
`SIGKILL` while the bridge call is in flight, and resumes from the last checkpoint on disk: the
incident is **claimed once** across the crash, and the bridge — in flight when the process died — is
opened a second time under one idempotency key.

```
crash: workflow child killed by SIGKILL during open_bridge
saved checkpoint: after_superstep at superstep 2, completed [input, collect_signals, claim_incident], next [open_bridge]
resumed: succeeded; ran after the resume: open_bridge, handover, final
collect_signals took 2 attempts before the crash; watch-feed calls 2, claims 1, bridges opened 2
```

The nightly digest queues one agent run per night into an encrypted `FileDurableRunStore` and drains
it with a `DurableRunWorker` in this process — so, unlike the CLI's worker, the agent's tools really
run.

---

## Limits

- **The step that was running when a process died runs again on resume**: a checkpoint is taken only
  *between* supersteps. Every tool step is written to tolerate that — the pages are rewritten
  identically, the test edits are re-checked against the file as it now is, and the night shift's
  external calls carry an idempotency key. A workflow with tool steps and no durable tool journal
  warns about this once per process; that warning is expected.
- **The test-mender is conservative by design.** It will leave work unresolved rather than guess,
  and `npm run sonar`'s gate, your CI and your review are still what decide whether a night's edits
  are right. Read the diff before you merge a night.
- **A keyless pass documents, but reasons only as far as a program can.** The deterministic
  stand-in writes the pages from the change report and makes only the test edits that are certain.
  Name a model for the rest.
- `KEEPER_MAX_FILES` caps one pass; a very large day is caught up over several nights.
- A saved checkpoint holds each step's output as plain text in `.nightshift/`.
- `sonarqube-scanner@5.1.0` pulls in `node-forge`, which carries two low-severity advisories
  (`GHSA-w73w-hhm4-q25p`). It is a dev-only dependency used when uploading an analysis, and the only
  `npm audit fix` available is a *downgrade* of the scanner, so it is left as it is.
