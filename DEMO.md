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

## Pulling the plug on camera, yourself

`npm run night:unattended` kills the shift for you at three in the morning. To do it by hand instead
— which films better, because the kill visibly comes from you — start the shift with `npm run night`
and use two PowerShell windows. **Not Git Bash:** its `kill` uses MSYS process ids that do not match
Windows ones, so the kill misses.

The shift names itself before its first cycle, and then prints one line per duty cycle:

```
==========================================================================
  A NEW SHIFT STARTS HERE.
  session       20261223T230000Z__session
  ends at       2026-12-24T05:00:00.000Z   <- unchanged by a kill
  cycles so far 0
  next cycle    1
  resumes       0
  THIS PROCESS IS 27416. To pull its plug, from another terminal:
      taskkill /F /PID 27416      (Windows)
==========================================================================
  cycle   1  ·  23:00:06  ·  pushed "Add express shipping"  ·  program healthy  ·  keeper ran
  cycle   2  ·  23:05:09  ·  no push this cycle  ·  program healthy  ·  keeper ran
  cycle   3  ·  23:10:12  ·  no push this cycle  ·  program FAILING  ·  keeper ran
  cycle   4  ·  23:15:16  ·  no push this cycle  ·  program FAILING  ·  incident 20261223T231516Z__b82f0a95
```

Let four or five cycles go by, kill it from the second window, and run `npm run night` again in the
first. What the second process prints is the evidence:

```
==========================================================================
  REJOINING THE SHIFT THAT WAS ALREADY RUNNING — this is not a new one.
  session       20261223T230000Z__session        <- the same shift
  ends at       2026-12-24T05:00:00.000Z         <- the kill did not move it
  cycles so far 4
  next cycle    5, carrying on from 4            <- not cycle 1
  resumes       1
  THIS PROCESS IS 2984.                          <- a different process
==========================================================================
  cycle   5  ·  23:21:23  ·  no push this cycle  ·  program FAILING  ·  keeper ran
```

Five lines matter, and they are the difference between restarting and continuing: the **session id**
is the one from before, the **end time** has not moved, the **cycle count carries on** rather than
returning to 1, **resumes** has gone up, and the **process id is a different one**. A process that
had started afresh would show a new session, a new end time six hours later, and cycle 1.

It is written down as well as shown. The same run folder holds both halves —
`session.started … pid=27416 cyclesSoFar=0` and `session.resumed … pid=2984 cyclesSoFar=4` — and
`npm run night:report` reads the hours and `resumes: 1` back out of it in the morning.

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
