# NightShift XenoMorphs

**An Omega agent team that keeps a codebase's documentation and its unit tests in step with the code
— overnight, on everything the day pushed — and reports its own failures to you in the morning.**

Developers push all day. After the night hour one pass picks up everything that landed since the
keepers last caught up, writes the pages a new engineer reads first, and mends the unit tests the
day's changes broke. A third agent pair then reads the logs those passes wrote, raises what went
wrong as an incident, and drafts the fix — checked against Sonar's rules, staged, and left for you to
approve over coffee. Every pass checkpoints itself to disk, so a machine that dies halfway carries on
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
                                                  │
                                                  │  logs → incident-analyst → note.md
                                                  │       → fix-drafter → proposed/
                                                  │       → Sonar's rules → review.md
                                                  │  incidents/<night>__<failure>/  ← you decide
```

---

## What a reviewer can check, and how

| claim | the command that shows it |
| --- | --- |
| The agents run on Omega | `src/*/workflow.mjs` — `defineWorkflow`, `agentStep`, `toolStep` from `@future-agi/omega-core`, run by `AgentWorkflowRunner` |
| The repository is connected to SonarQube, and the gate passes on `main` | the project page on SonarQube Cloud; `npm run lint` runs Sonar's own JavaScript rules locally, and the CI job can upload the analysis with coverage — see [SonarQube](#sonarqube) |
| They work on their own for at least six hours, with a log to show it | `npm run night`, then `npm run night:report`; `npm run night:evidence` publishes that log, hours counted out of `steps.jsonl` |
| Stopped mid-job, the agents carry on rather than start over | `npm run demo:plug` — kill it yourself, then `-- show` reads the doc-keeper's answer out of Omega's checkpoint and `-- resume` finishes without asking it again |
| The agents have real work to do | `npm run demo:day` — eight commits to [`sample-app/`](sample-app/README.md), then one keeper pass documents them and mends the tests they broke |
| All of it, in three minutes | [`DEMO.md`](DEMO.md) |
| None of it needs an API key | `npm run check` — 96 tests, keyless and offline |

---

## Something for them to work on

Agents that keep documentation and tests current need a codebase that actually changes, so this
repository carries one: [`sample-app/`](sample-app/README.md), a small ordering service with a
product catalogue, pricing rules, invoices and a nightly batch run. It is not part of the agents —
it is what they work *on*.

The day's pushes live in `src/nightshift/pushes.mjs` as **eight real commits**, each chosen because
it forces a different kind of work. `npm run demo:day` applies the lot at once; a shift applies them
one at a time across the night.

| push | what the keepers' symbol reader sees | what it makes somebody do |
| --- | --- | --- |
| Add express shipping | `new_module (3 exports)` | a page that does not exist yet |
| Express the tax rate as a percentage | `fields_renamed (taxRate -> taxPercent)` | mend every test that named the old key — **and one caller the refactor forgot** |
| Charge shipping on the order total | `params ((order, rules) -> (order, rules, shippingPence))` | a changed call in each pricing test |
| Offer gift wrapping | `fields_added (giftWrapPence)` | a new rule to document beside the others |
| Print the currency symbol on every invoice | a modified module | **a second rule the invoice insists on and nobody added** |
| Drop the deprecated `priceOf` helper | `exports_removed (priceOf)` | a test that imports something gone |
| Say what `weightOf` weighs and in what | `exports_removed (weightOf)`, `exports_added (orderWeightGrams)` | a rename to carry into the tests that call it |
| Ask the pricing rules for the names they have | `fields_added (symbol)` | **the repair: every order can be invoiced again** |

The second push is the one that closes the loop. It renames the rule in `pricing.mjs` and leaves
`invoice.mjs` still asking for `taxRate` — exactly as a real refactor forgets a caller. `invoice.mjs`
checks every rule it needs *by name* before using it, so the program does not quietly invoice `NaN`:
it throws `pricing rule taxRate is missing from the defaults`, and `service.mjs` records that against
the operation that threw, in the same step log the watcher reads. **That is where the incident comes
from** — a program genuinely breaking, not a failure anybody staged. Push 5 makes the same failure
name two missing rules, which is a different error and therefore a second incident; push 8 repairs
both, so the night ends with the program healthy.

```bash
node src/keeper/overnight.mjs init sample-app
npm run demo:keeper     # last night: the keepers catch up with the app as it stands
npm run demo:day        # the day's eight pushes, committed
npm run demo:keeper     # tonight: document the changes, mend the tests
npm run demo:test       # the app's suite — the mended assertions, and what is now genuinely broken
npm run demo:orders     # the batch fails on every order
npm run demo:watcher    # that failure, triaged and drafted
npm run demo:review     # what is waiting for you
```

The catch-up pass is not optional, and `demo:day` refuses to run without it: with no baseline the
keepers read every module as new, and a new module forces no test to be mended — which is half the
point. One run of the chain above produced, with no model and no network:

```
tonight:  changed: src/shipping.mjs, src/catalog.mjs, src/pricing.mjs
          docs written: 5, tests edited: 6
watcher:  incident 20261222T172201Z__b82f0a95eda0 (medium), sonar check of the draft: passed
          suspects: src/invoice.mjs, src/service.mjs
```

Six edits across two test files, every one of them a `taxRate` → `taxPercent` call site; the value
judgements beside them were left alone, which is the test-mender behaving as documented.

---

## The agents

| agent | what it decides |
| --- | --- |
| **`doc-keeper`** | What a newcomer needs to be told about each changed module, and — in `apiChanges` — what each change means for the code that calls it. |
| **`test-mender`** | Which unit test code that change *forces* to change: a renamed field, a dropped field, a moved parameter list, an export that is gone. |
| **`incident-analyst`** | What went wrong in the night's logs, where, and which source files the evidence actually implicates. |
| **`fix-drafter`** | The smallest change that addresses that cause — drafted, never applied. |

They are plain Omega `AgentSpec`s (`src/keeper/agents.mjs`) run as agent steps of one
`AgentWorkflowRunner` graph, and the hand-off between them is the point: the first establishes what
the change *is*, the second acts on it. The doc-keeper's `apiChanges` list is passed as an argument
to the step that finds the affected tests, which puts it in front of the test-mender together with
the test sources.

Every spec carries `tools: []`. An agent step whose spec has no `tools` key is offered every tool in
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

### The overnight incident watcher

The keepers write a step log for every pass. The watcher reads those logs — and any application log
you name in `WATCHER_LOG_FILES` — finds the failures nobody has been told about yet, and turns each
of them into one folder under `incidents/`:

| file | what it is |
| --- | --- |
| `note.md` | what went wrong, where, and what it means, as the analyst wrote it |
| `proposed/` | the drafted files, laid out exactly as they would sit in the repository |
| `review.md` | the verdict: the draft, the Sonar check of it, and how to approve or reject it |
| `review.json` | the same verdict as data, which the approval CLI reads and writes back |
| `before/` | the original of every file an approval overwrote |

**Nothing in `proposed/` is part of the repository until you approve it.** That split is the whole
point: the agents may be wrong at 03:00, and a wrong patch that was never applied costs you a
morning's reading rather than a bad deploy.

Before you are asked to look at it, the draft is run through the project's own gate — the same
`eslint-plugin-sonarjs` rules `npm run lint` runs — *as the file it would become*, so the
configuration that applies to `src/` or `test/` is the configuration it is judged by. A draft that
trips a Sonar rule is reported as `failed` in `review.md`, and the repository never saw it.

```bash
npm run watcher            # one pass over the logs
npm run watcher:status     # new failures, and what is waiting for you
npm run watcher:review     # the morning list
npm run watcher:show -- <incident>
npm run watcher:approve -- <incident>     # copies proposed/ into the working tree
npm run watcher:reject  -- <incident> "the cause is elsewhere"
```

Approving lands the change in your working tree and stops there: it does not commit and does not
push, so you read the diff and run `npm run check` before any of it becomes history.

Keyless, the drafter stages a **reproduction** rather than a repair — one `it.todo` per failure the
night recorded — and lists every judgement call as unresolved. Name a model in `OMEGA_LIVE_MODEL`
and the same prompt drafts the repair itself, as exact `find`/`replace` edits that the staging step
refuses unless each snippet appears in its file exactly once.

---

## Setup

**Requirements.** Node 22.12 or newer (`npm run sonar` needs it; everything else runs on 20.11+).
No API key and no network are needed: with no model named, all four agents answer through a
deterministic keyless stand-in, so you can see the whole pipeline work before you spend anything.

```bash
git clone https://github.com/silver-bullet007/NightShift-Team-XenoMorphs.git
cd NightShift-Team-XenoMorphs
npm install
```

### Watching all four agents work, in about two minutes

The fastest way to see what this does is to give the agents a day's work and let them do it. Every
command below is keyless and offline, and everything happens inside
[`sample-app/`](sample-app/README.md), the ordering service they watch:

```bash
node src/keeper/overnight.mjs init sample-app   # anchor the schedule
npm run demo:keeper      # the keepers catch up with the app as it stands
npm run demo:day         # a day of eight commits lands
npm run demo:keeper      # tonight: doc-keeper writes the pages, test-mender mends the tests
npm run demo:orders      # the app now fails on every order
npm run demo:watcher     # incident-analyst triages it, fix-drafter drafts the repair
npm run demo:review      # what is waiting for your approval
```

Then read `git status` (what the agents changed), `sample-app/runs/*/run.log` (every step they took)
and `sample-app/incidents/*/review.md` (the drafted fix and Sonar's verdict on it). To run the same
thing unattended across a night instead, see [Holding the watch](#holding-the-watch-for-a-whole-shift).

### Running it on a schedule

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

The watcher is the same shape: nine steps, one per superstep, one checkpoint each
(`src/watcher/workflow.mjs`).

| step | what happens |
| --- | --- |
| `scan_logs` | The failures in the night's logs that have not been triaged yet. |
| `triage_brief` | **incident-analyst** reads them and writes the note. |
| `write_note` | `note.md` is written into a new incident folder. |
| `fix_brief` | **fix-drafter** reads the note and the suspect files, and drafts the change. |
| `stage_fix` | The draft is staged under `proposed/`, inside `src`, `test` or `docs` only. |
| `check_fix` | Sonar's JavaScript rules are run over the staged draft. |
| `await_approval` | The verdict is written, and the incident is left for a person. |
| `commit_seen` | The triaged failures are recorded — last of all. |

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

## Holding the watch for a whole shift

Cron is enough for one night's pass. A *shift* is one process that stays up and keeps working:

```bash
npm run night                       # six hours over sample-app, generating its own work
npm run night -- --hours 8 --interval 600
npm run night:status                # the shift on disk right now
npm run night:report                # what it did, and for how long
npm run night:proof                 # what the logs say about a kill it was carried on from
npm run morning                     # the handover it leaves on your desk
npm run night:evidence              # copy that log into evidence/, where it can be committed

npm run shift                       # the same, watching this repository and generating nothing
```

Each **duty cycle** ticks the keepers' overnight schedule and then runs the watcher over the logs
that tick just wrote — in that order, so a keeper pass that failed at 02:15 is triaged in the same
cycle rather than a night later. Between cycles the process sleeps.

**The work is spaced, not continuous.** Six hours at five-minute cycles is ~72 short cycles with
gaps, and a cycle with nothing to do calls no model at all: a tick that is not due returns before any
workflow starts, and a watcher pass with no new failure returns before its first agent step. What
fills the six hours is the *span*, which is what the log has to show.

### A night that gives itself something to do

A shift that only watches a quiet repository logs 72 empty cycles. `--traffic` (what `npm run night`
turns on) makes the night produce its own work, which is the point of having a
[`sample-app/`](sample-app/README.md) at all. Each cycle:

1. **commits one of the day's pushes** to the watched checkout — spread so the eight of them span the
   whole shift, about one every 45 minutes at the default cadence;
2. **runs that checkout's batch program**, which writes its own step log;
3. ticks the keepers, who document the commit that just landed and mend the tests it broke;
4. runs the watcher, which reads the log the program just wrote.

So the night has an arc rather than a single event: the program is healthy, a push at ~00:45 renames
a pricing rule and breaks it, a push at ~02:15 makes the invoice insist on a second rule and the
failure names both, and the last push repairs it. Incidents appear when a *new kind* of failure
arrives — `seen.json` means the same error is raised once, not once per batch run.

```
[…T23:00:02Z] traffic.planned pushesLeft=8/8 everyCycles=9 aboutEveryMinutes=45 roomForCycles=72
[…T23:00:04Z] traffic.push cycle-1 push=1/8 message=Add express shipping commit=4f1c2ab changes=new_module(3 exports)
[…T23:00:06Z] traffic.batch cycle-1 ran=true healthy=true failures=0
[…T23:45:11Z] traffic.push cycle-10 push=2/8 message=Express the tax rate as a percentage commit=9bd30e7
[…T23:45:14Z] traffic.batch cycle-10 ran=true healthy=false failures=3 error=FAILED SO-4401 at buildInvoice: …
[…T23:45:22Z] duty.keeper cycle-10 outcome=ran pass=succeeded
[…T23:45:29Z] duty.watcher cycle-10 status=succeeded signals=1 incident=…__b82f0a95eda0 check=passed
```

The commits are real commits, so `npm run night:report` lists them with their SHAs, and a rehearsal
you do not want in the history is `--no-commit`. Git is resolved to an absolute path, never through
`PATH`.

### A night nobody has to stay up for

Proving that a shift survives being killed means killing it in the middle, and the middle of a night
is three in the morning. So that part is automated too:

```bash
npm run night:unattended                       # six hours, the plug pulled about halfway
npm run night:unattended -- --kill-after 150   # pull it 150 minutes in instead
npm run night:unattended -- --no-kill          # hold the shift, interrupt nothing
```

It runs the shift as a child, kills it, waits, and starts it again — and the restarted process
rejoins the same session, with the same id and the same end time, exactly as a person doing it by
hand would. Two details are what make the kill worth anything:

- **It is a real kill.** `SIGKILL` on a POSIX host, `TerminateProcess` on Windows. No handler runs,
  nothing is flushed, and the shift gets no chance to save itself on the way out.
- **It lands in the work.** A shift sleeps between duty cycles, so a kill at a fixed minute would
  usually interrupt a sleep and prove little. Past the deadline it watches the shift's own step log
  and kills once a cycle is in progress — mid-push, mid-keeper-pass or mid-watcher-pass.

Everything both processes print is copied to `unattended-night.txt` as it happens, so the kill and
the restart are written down even if nothing was recorded on screen:

```
[…T22:41:39Z] starting the shift (first process)
[…T22:42:03Z] the kill is due; waiting for a duty cycle to be in progress (up to 10 min)
[…T22:42:31Z] caught it at: duty.keeper cycle-5
[…T22:42:31Z] PULLING THE PLUG: SIGKILL 12340 — no handler, no cleanup, no flush
[…T22:42:31Z] first process ended: SIGKILL
[…T22:42:34Z] starting the shift again (second process); it should rejoin the same session
[…T22:44:12Z] second process ended: code 0
```

and the shift's own log, read back with `npm run night:report`, is the other half of it:

```
session.started  session=20261222T224148Z__session endsAt=…T22:44:12Z cyclesSoFar=0
session.resumed  session=20261222T224148Z__session endsAt=…T22:44:12Z cyclesSoFar=4
session.finished session=20261222T224148Z__session cycles=13 resumes=1
```

One session, one end time that did not move, and a `resumes: 1` nobody had to set an alarm for.

### The morning report

A shift that writes only a machine-readable log hands over nothing: somebody still has to read
seventy-odd timestamped lines to find the one thing waiting for them. `npm run morning` is the
handover — read back out of the logs, so it can be produced hours later, by a different process,
and still be exactly what happened:

```markdown
# Good morning. Here is the night of 2026-12-22.

I worked from 23:50 to 05:50 — 6.0 hours, 72 cycles.

## Needs you

- **20261223T003052Z__b82f0a95eda0** (medium) — buildInvoice failed overnight.
  Sonar's rules on the drafted fix: **passed**. Staged: `test/incidents/….test.mjs`.

## What I did

- 8 change(s) landed in the codebase while I watched
- 11 documentation page(s) written or rewritten across 72 pass(es)
- 6 unit test assertion(s) mended, 0 test file(s) written
- 72 run(s) of the program, 44 of which came back failing

## What went wrong

- the program I watch failed 44 of its 72 runs. A push renamed a pricing rule and left one
  caller behind; I raised it rather than fixing it myself.
- I was killed 1 time(s) and started again. I picked up at the next cycle rather than the
  first, and the shift still ended when it was always going to.

## The night, as it happened

- `23:50` the shift began
- `00:30` a developer pushed "Express the tax rate as a percentage" (16b33b7)
- `00:30` **the program started failing: buildInvoice: pricing rule taxRate is missing**
- `00:30` **the watcher raised incident 20261223T003052Z__b82f0a95eda0**
- `00:39` **the process was killed and started again; it carried on at cycle 11**
```

It opens with what needs a person rather than what went well, and what went wrong gets a section
rather than a footnote — the failures, the test edits left unresolved, and the kill it was carried
on from. A handover that only lists wins is not a handover. `npm run morning` files it beside the
shift's log in `evidence/<session>/morning-report.md`, where it can be committed.

### Reading the evidence back

`npm run night:proof` answers the only question that matters about a pulled plug — *did it carry on,
or start over?* — by reading the logs rather than asserting anything, and it reports the two levels
separately because they are different claims:

```
  THE SHIFT
  session.started   2026-12-22T23:23:06.069Z   process 27416
  session.resumed   2026-12-22T23:23:23.290Z
    session         20261222T232306Z__session   <- THE SAME ONE
    ends at         2026-12-22T23:35:06.067Z    <- UNMOVED BY THE KILL
    process         2984                        <- A DIFFERENT PROCESS
    cycles so far   4
  the cycle after the kill was 5, not 1.
  PROVEN: one shift, one end time, and the cycle count carried on across the kill.

  THE AGENTS' OWN WORK
  20261222T233658Z__night-20261222T233657Z
    killed inside   apply_doc_updates
    had finished    input, scan_changes, doc_brief
    agent work kept doc-keeper (doc_brief)
    ran after       apply_doc_updates, find_affected_tests, test_brief, …
    asked again     NO AGENT WAS ASKED AGAIN
  PROVEN: an agent's work was checkpointed by Omega, survived the kill, and was used
  by the restarted process instead of being done a second time.
```

The second half needs the kill to have landed *inside* a pass, and a duty cycle is seconds of work
between minutes of sleep — so a kill usually interrupts the sleep, and the report says so rather
than reporting the first claim as the second. `npm run demo:plug` is the way to land one
deliberately.

Three properties make it a shift rather than a loop, and the suite asserts each:

- **Durable.** The session is written to disk after every cycle. A process killed four hours in
  restarts into the *same* session — same id, same end time, same log folder — and the shift still
  ends when it was always going to end.
- **Unattended.** A cycle that throws is recorded as `duty.failed` and the shift continues. The
  failing pass keeps its own checkpoint, so the next cycle picks it up where it died, and the watcher
  reads the failure out of this very log and raises it for the morning.
- **Accountable.** `npm run shift:report` counts the hours out of the log rather than out of anyone's
  word: first entry, last entry, cycles, resumes, failures, and the incidents raised.

`runs/` is gitignored — and so is every `*.log` — because one host's run log is evidence, not
source. That is the right default until the morning you need to *show* the night: a reviewer reading
this repository on GitHub cannot see a folder nobody pushed. `npm run shift:evidence` copies one
shift into the tracked `evidence/<session>/` folder as `report.md` (the hours, the cycles, the
resumes, and the whole human log inline) and `steps.jsonl` (the timeline, copied character for
character, so nobody has to trust the summary). Commit that folder and the night is published with
the code.

```json
{
  "sessionId": "20261221T200000Z__session",
  "startedAt": "2026-12-21T20:00:01.118Z",
  "lastEntryAt": "2026-12-22T02:00:04.902Z",
  "elapsedHours": 6,
  "cycles": 72,
  "resumes": 1,
  "failures": 0,
  "incidents": ["20261221T221504Z__fe40e8679e19"],
  "heldForSixHours": true
}
```

## The pull-the-plug drill

```bash
npm run drill            # the keepers: killed inside apply_doc_updates
npm run drill watcher    # the watcher: killed inside stage_fix

npm run demo:plug        # the same thing, but you do the killing
```

`npm run demo:plug` is the one to put in front of a person. It runs a real pass over a copy of
`sample-app/`, stops once the doc-keeper's work is checkpointed, and prints its own process id so
somebody can kill it from another terminal. Then `npm run demo:plug -- show` reads Omega's
`checkpoint.json` while that process is dead and prints **the agent's answer out of it** — its
`agentId`, the length of what it wrote, the summary it reached, the API change it worked out — and
`npm run demo:plug -- resume` finishes the pass and reports whether the doc-keeper was asked a second
time. It was not: the resumed run's log starts at `apply_doc_updates`, the step the kill landed in,
and the check is made against that log rather than claimed.

It is a real drill, not a simulation of one. A child process runs the actual pipeline against a
scratch checkout under `.nightshift/drill/`; the step named by `KEEPER_HANG_AT` never returns; the
drill waits until the checkpoint on disk says the pass has reached that step, then sends **SIGKILL**,
which no handler of ours can intercept. A second process is started with the hang removed.

```
reached apply_doc_updates: completed [input, scan_changes, doc_brief]
  agent work the checkpoint holds: doc-keeper (doc_brief)
  agent work the restart must still do: test-mender (test_brief)
pulling the plug (SIGKILL 27060) — no handler, no cleanup, no flush
checkpoint on disk: phase=after_superstep superstep=2 next=[apply_doc_updates]
starting it again, with the hang removed
PASS: the restarted process continued …/runs/20261222T222146Z__keeper from apply_doc_updates and finished.
```

The two indented lines are the point of the drill. **It is the agents' work that survives**, not
merely a process: the doc-keeper had already decided the pages when the plug came out, the restarted
process wrote them from that restored decision rather than asking again, and the test-mender then ran
for the first time in the second process. The kill lands at `apply_doc_updates` for exactly that
reason — between one agent's work and the next's.

The log it prints is one folder, before and after the kill: the steps the first process finished, the
`run.resumed` line, and the remaining steps the second one ran.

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
# 1. Create the project at https://sonarcloud.io; note its organization slug and its project key.
# 2. Put SONAR_ORGANIZATION and SONAR_TOKEN in .env, or in your CI secrets.
npm run coverage      # measures coverage, so the gate judges it instead of assuming it
npm run sonar
```

`sonar-project.properties` says *what* to analyse (`src` and `sample-app/src` as sources, the test
trees as tests; `docs/`, `runs/`, `incidents/` and `.nightshift/` excluded, since the first is
written by the doc-keeper, the third is what the watcher staged for review, and the rest are one
pass's logs and state). The organization and the token are secrets and are deliberately not in it:
`scripts/sonar.mjs` reads them from the environment and exits `78` with a readable message when they
are absent.

**On main, in CI.** `.github/workflows/ci.yml` runs lint and the whole suite on every push and pull
request, and on pushes to `main` it measures coverage and runs this same `npm run sonar` with
`--wait`, which waits for the quality gate and **fails the job when the gate fails**.

### Connecting the repository: two paths, and only one of them is needed

SonarQube Cloud can analyse this repository in either of two ways, and **they are mutually
exclusive** — Cloud refuses a CI analysis of a project whose Automatic Analysis is on.

| | **Automatic Analysis** | **CI analysis** |
| --- | --- | --- |
| who runs it | SonarQube Cloud, on every push | the `sonarqube` job in this workflow |
| set-up | import the repository; nothing else | a token and a variable, below |
| quality gate on `main` | yes, real | yes |
| coverage counted by the gate | **no** | yes, via `npm run coverage` |
| a failing gate fails the build | no | yes |

**Automatic Analysis is enough for a public repository, and it is free.** Import the repository at
sonarcloud.io and the gate runs itself; the project page is the link to show. This repository's own
gate passes that way, under the key SonarQube Cloud assigned on import
(`<your-login>_<repo-name>`), which is deliberately *not* the key in `sonar-project.properties`.

Take the CI path only when you want the two rows the table marks *no*: coverage judged by the gate,
and a failing gate failing the build. It needs three settings, in *Settings → Secrets and variables
→ Actions* — the secret on the **Secrets** tab, the variables on the **Variables** tab:

| setting | where | what it is |
| --- | --- | --- |
| `SONAR_TOKEN` | repository **secret** | an analysis token: *My Account → Security* on SonarQube Cloud |
| `SONAR_ORGANIZATION` | repository **variable** | the slug in `https://sonarcloud.io/organizations/<slug>` |
| `SONAR_PROJECT_KEY` | repository **variable** | the key Cloud shows, when it differs from the properties file |

and two changes on the Cloud side, each of which otherwise fails the job in a way its message does
not immediately explain:

- **Turn Automatic Analysis off** — *Administration → Analysis Method*. Do this only as part of
  switching to CI: on its own it deletes a working gate and leaves nothing in its place.
- **Match the project key.** `sonar-project.properties` says `nightshift-team-xenomorphs`, and an
  imported project is usually `<your-login>_<repo-name>`. Set `SONAR_PROJECT_KEY` to whatever Cloud
  shows — the variable wins, so no commit is needed — or rename the key in Cloud.

Then trigger the first analysis from *Actions → CI → **Run workflow*** on `main`, without inventing
a commit to push. The default *Sonar way* gate asks for 80% coverage of new code, which is why the
job runs `npm run coverage` before the analysis and carries both lcov reports with it.

**Until `SONAR_ORGANIZATION` is set, the job is skipped rather than failed.** It used to fail, which
put a red cross on `main` reading *SonarQube quality gate — failed*: true of the job, and badly
misleading about the code, since the analysis had not run at all. A repository analysed
automatically, or not connected at all, has no CI gate to pass, so the honest state is "not
applicable".

The CI path is deliberately the project's own script rather than a third-party action: the analysis
it uploads is the one you can reproduce locally with one command.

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
| `WATCHER_INCIDENTS_DIR` / `WATCHER_STATE_DIR` | `incidents` / `.nightshift/watcher` | where the watcher leaves a review, and what it remembers |
| `WATCHER_LOG_FILES` | unset | application logs outside `runs/` to read as well, comma-separated |
| `WATCHER_APPLY` | `1` | `0` reports the note and the draft without writing either, and triages nothing |
| `WATCHER_MAX_SIGNALS` | `25` | the most failures one pass takes on |
| `NIGHTSHIFT_SESSION_HOURS` | `6` | how long `npm run shift` holds the watch |
| `NIGHTSHIFT_TICK_SECONDS` | `300` | the gap between duty cycles |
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
| `watcher/seen.json` | the failures already triaged, so one incident is raised once |
| `watcher/checkpoint.json` | the watcher pass a kill left behind |
| `supervisor/session.json` | the shift a restarted process rejoins |
| `drill/` | the scratch checkouts `npm run drill` kills a pass in |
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
  watcher/
    agents.mjs              the analyst and the drafter, and their contracts
    workflow.mjs            the nine-step graph they run in
    run.mjs                 one pass, its resume, and its status
    signals.mjs             the failures in the logs, and the ones already triaged
    incidents.mjs           the note, the staged draft, the verdict, and the approval
    sonar-check.mjs         Sonar's rules, run on a draft before anybody is asked to approve it
    approve.mjs             the morning review: list, show, approve, reject
    tools.mjs, config.mjs, offline-replies.mjs
  nightshift/
    supervisor.mjs          the shift: duty cycles, the session, and the hours on record
    traffic.mjs             the night's own commits, and the program it runs every cycle
    pushes.mjs              the day's eight pushes, and what each gives the agents to do
    evidence.mjs            one shift's log, copied out of runs/ into the tracked evidence/ folder
  lib/
    checkpoint-store.mjs    the write-through checkpoint store both pipelines share
    json-text.mjs, jsonl.mjs
  crash-safe/, nightly/     the night shift (below)
scripts/
  sonar.mjs                 the SonarQube Cloud upload, and the quality gate wait
  pull-the-plug.mjs         the drill: SIGKILL mid-step, restart, prove it continued
.github/workflows/ci.yml    lint and tests everywhere; the quality gate on main
test/
  keeper.test.mjs           a field rename reaching docs and tests; the log; a SIGKILLed pass
  overnight.test.mjs        a day of pushes; missed nights; a night left unfinished
  watcher.test.mjs          a failed night triaged, drafted, checked, approved and rejected
  supervisor.test.mjs       a shift held to its end, killed halfway, throwing, and making its own work
  traffic.test.mjs          the day's pushes against the real app: it breaks, and then recovers
sample-app/                 the ordering service the agents work on (its own README)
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
- **The watcher proposes; it never applies.** A drafted fix sits in `incidents/<id>/proposed/` until
  somebody runs `watcher:approve`, and approving puts it in the working tree without committing it.
  Keyless, what it drafts is a reproduction rather than a repair — see above.
- **The test-mender is conservative by design.** It will leave work unresolved rather than guess,
  and `npm run sonar`'s gate, your CI and your review are still what decide whether a night's edits
  are right. Read the diff before you merge a night.
- **A keyless pass documents, but reasons only as far as a program can.** The deterministic
  stand-in writes the pages from the change report and makes only the test edits that are certain.
  Name a model for the rest.
- **The suite runs one test file at a time** (`--test-concurrency=1`). Several of these files spawn
  child processes and kill them mid-step; run in parallel they contend for memory badly enough to
  stall on a loaded machine. Sequentially the 74 tests take about 100 seconds.
- `KEEPER_MAX_FILES` caps one pass; a very large day is caught up over several nights.
- A saved checkpoint holds each step's output as plain text in `.nightshift/`.
- `sonarqube-scanner@5.1.0` pulls in `node-forge`, which carries two low-severity advisories
  (`GHSA-w73w-hhm4-q25p`). It is a dev-only dependency used when uploading an analysis, and the only
  `npm audit fix` available is a *downgrade* of the scanner, so it is left as it is.
