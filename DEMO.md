# The three-minute demo

Everything below is a command in this repository. Nothing is staged, faked or edited in post: the
only thing that has to be prepared in advance is the six-hour shift, because it takes six hours.

## The night before you record

```bash
npm install

# The codebase the agents work on, brought to a state where the night's pushes mean something.
node src/keeper/overnight.mjs init sample-app
npm run demo:keeper          # the keepers catch up with sample-app as it stands

npm run night:unattended     # leave it running: six hours, and it pulls its own plug halfway
```

Leave it running overnight in its own terminal. It commits one change to `sample-app/` roughly every
45 minutes, runs that program every five, documents what it pushed and mends the tests — and triages
the failures its own pushes cause. About three hours in it kills itself with `SIGKILL` and starts
again, so `night:report` shows `resumes: 1` with the end time unmoved and nobody had to set an alarm.

The machine must not sleep while this runs. The *display* going dark is fine; suspending the system
is not:

```powershell
powercfg /change standby-timeout-ac 0        # never sleep on mains power
powercfg /change hibernate-timeout-ac 0
```

Do not try to screen-record the six hours. Windows recorders stop when the session locks, and the
evidence a reviewer wants is the log, not six hours of a dark screen: `unattended-night.txt` holds
the kill and the restart, and `npm run night:evidence` publishes the shift's own log.

In the morning you will have: eight commits you did not make, pages and test edits sitting
uncommitted in the working tree, two or three incidents awaiting approval, and one log spanning the
night.

Set the two repository settings so the quality gate has run on `main` at least once: the secret
`SONAR_TOKEN` and the variable `SONAR_ORGANIZATION` (Settings → Secrets and variables → Actions).

---

## The shot list

### 0:00 — what it is (20s)

One sentence over the diagram at the top of `README.md`:

> Developers push all day. Overnight, four Omega agents keep the documentation and the unit tests in
> step with the code, and report their own failures to you in the morning.

### 0:20 — what happened while you slept (25s)

```bash
git log --oneline -9          # commits you did not make, timestamped through the night
git status --short            # and what the agents wrote about them, still uncommitted
```

Say the split out loud: **`git log` is what the shift pushed, `git status` is what the agents did
about it** — pages under `sample-app/docs/`, and edits to tests the pushes broke. A push commits only
its own files, so the two never get mixed up.

### 0:45 — the documentation and the tests kept up (30s)

```bash
cat sample-app/docs/modules/shipping.md     # a module that did not exist last night
git diff --stat -- sample-app/test
git diff -- sample-app/test/pricing.test.mjs
```

Scroll the diff: every edit is a `taxRate` → `taxPercent` call site, and the assertions *beside* them
are untouched — the test-mender mends what the rename forces and leaves a judgement call for a
person rather than guessing at it.

### 1:15 — the program broke, and the watcher reported it (35s)

```bash
grep -n "traffic.batch\|duty.watcher" sample-app/runs/*__session/run.log | head -20
```

The night's arc in one screen: `healthy=true` until the rename push lands, `failures=3` after it, and
the watcher raising it a minute later. Say what the failure is — the refactor renamed a pricing rule
and forgot `invoice.mjs`. Nobody staged it.

```bash
npm run demo:review           # what is waiting for you
cat sample-app/incidents/*/note.md
cat sample-app/incidents/*/review.md
```

The note names `src/invoice.mjs` first — the file actually responsible. Then the line that matters:
**nothing in `proposed/` touches the repository until a person approves it, and the draft is run
through the same SonarJS rules `npm run lint` gates on before you are asked to look at it** —
`sonar check of the draft: passed`.

### 1:50 — pull the plug (35s)

```bash
npm run drill
```

Let it play. The screen shows, in order: the step it reached, `SIGKILL`, the checkpoint on disk, the
restart, and one run folder with the `run.resumed` line in the middle of it. Read the last line out:

```
PASS: the restarted process continued …/runs/20261221T201444Z__keeper from apply_doc_updates and finished.
```

### 2:25 — six hours, unattended (20s)

```bash
npm run night:report
npm run night:evidence       # and commit evidence/<session>/ so the log is on GitHub too
```

Point at `elapsedHours`, `cycles`, `resumes: 1`, `heldForSixHours: true`, and the `pushes` list with
its commit SHAs. Then scroll the log it prints underneath: `session.started`, the duty cycles,
`session.resumed` where you killed it, and `session.finished`. The hours are counted out of the log,
not asserted.

### 2:45 — the quality gate (10s)

Show the green **SonarQube quality gate** job on the latest push to `main` in the Actions tab, and
the project on SonarQube Cloud beside it. Say that CI runs the project's own `npm run sonar -- --wait`,
so a failing gate fails the build.

### 2:55 — close (5s)

```bash
npm run check                 # lint, then 96 tests — no API key, no network
```

---

## If you have thirty seconds spare

```bash
npm run drill watcher                        # the same plug-pull, on the watcher pipeline
npm run watcher:approve -- <incident>        # approve the drafted fix; it lands uncommitted
git diff -- sample-app/test                  # read it before it becomes history
```

## Starting over

The night leaves eight commits and writes the rest into ignored folders, so a second take is:

```bash
git reset --hard <the commit before the night started>
git clean -fdx -- sample-app
node src/keeper/overnight.mjs init sample-app && npm run demo:keeper
```

## If the six hours are not an option

The same chain runs in about two minutes, compressed, and leaves the same artefacts — only the
`elapsedHours` differ:

```bash
npm run night -- --hours 0.05 --interval 10 --no-commit
```
