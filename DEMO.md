# The three-minute demo

Everything below is a command in this repository. Nothing is staged, faked or edited in post: the
only thing that has to be prepared in advance is the six-hour shift, because it takes six hours.

## The night before you record

```bash
npm install
npm run keeper:init          # anchors keeper.schedule.json at the last night hour
npm run shift                # leave it running: six hours, one duty cycle every five minutes
```

Leave the shift running overnight in its own terminal (or `nohup npm run shift &`). In the middle of
it, kill that terminal and start `npm run shift` again — that single act gives you both the six-hour
log *and* the resume in it, and `shift:report` will show `resumes: 1` with the end time unmoved.

Set the two repository settings so the quality gate has run on `main` at least once: the secret
`SONAR_TOKEN` and the variable `SONAR_ORGANIZATION` (Settings → Secrets and variables → Actions).

---

## The shot list

### 0:00 — what it is (20s)

One sentence over the diagram at the top of `README.md`:

> Developers push all day. Overnight, four Omega agents keep the documentation and the unit tests in
> step with the code, and report their own failures to you in the morning.

### 0:20 — the day is handed over (30s)

```bash
git log --oneline -3          # the day's pushes
npm run keeper:handover       # run tonight's pass now, whatever the hour says
git status --short            # the pages and the test edits it just made
```

Point at one page in `docs/modules/` and at the `runs/<timestamp>__night-…/run.log` line that wrote
it. Say: two agents, one hand-off — `doc-keeper` establishes what changed, `test-mender` acts on it.

### 0:50 — the watcher raises the night's failure (30s)

```bash
npm run watcher               # reads the logs the passes just wrote
cat incidents/*/review.md     # the note, the drafted fix, and Sonar's verdict on it
npm run watcher:approve -- <incident>
git diff                      # the fix is in the tree now, and not committed
```

Say the line that matters: **nothing in `proposed/` touches the repository until a person approves
it, and the draft is run through the same SonarJS rules `npm run lint` gates on before you are asked
to look at it.**

### 1:20 — pull the plug (40s)

```bash
npm run drill
```

Let it play. The screen shows, in order: the step it reached, `SIGKILL`, the checkpoint on disk, the
restart, and one run folder with the `run.resumed` line in the middle of it. Read the last line out:

```
PASS: the restarted process continued …/runs/20261221T201444Z__keeper from apply_doc_updates and finished.
```

### 2:00 — six hours, unattended (30s)

```bash
npm run shift:report
npm run shift:evidence       # and commit evidence/<session>/ so the log is on GitHub too
```

Point at `elapsedHours`, `cycles`, `resumes: 1` and `heldForSixHours: true`, then scroll the log it
prints underneath: `session.started`, the duty cycles, `session.resumed` where you killed it, and
`session.finished`. The hours are counted out of the log, not asserted.

### 2:30 — the quality gate (20s)

Show the green **SonarQube quality gate** job on the latest push to `main` in the Actions tab, and
the project on SonarQube Cloud beside it. Say that CI runs the project's own `npm run sonar -- --wait`,
so a failing gate fails the build.

### 2:50 — close (10s)

```bash
npm run check                 # lint, then 74 tests — no API key, no network
```

---

## If you have thirty seconds spare

```bash
npm run drill watcher         # the same plug-pull, on the watcher pipeline
npm run watcher:status        # what is waiting for a person right now
```
