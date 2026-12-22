# The three-minute demo

Everything below is a command in this repository. Nothing is staged, faked or edited in post: the
only thing that has to be prepared in advance is the six-hour shift, because it takes six hours.

## The night before you record

```bash
npm install

# The codebase the agents work on, brought to a state where the day's pushes mean something.
node src/keeper/overnight.mjs init sample-app
npm run demo:keeper          # last night: the keepers catch up with sample-app as it stands

npm run keeper:init          # anchors this repository's own schedule at the last night hour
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

### 0:20 — a day of pushes (25s)

```bash
npm run demo:day              # four real commits to sample-app/
git log --oneline -4          # the day, as a team pushed it
```

It prints what the keepers' own symbol reader sees in each push. Read one line out:
`fields_renamed (taxRate -> taxPercent)`. Say that this is the change a unit test cannot survive.

### 0:45 — the keepers work the night (30s)

```bash
npm run demo:keeper           # tonight's pass: document the changes, mend the tests
git diff --stat -- sample-app/test
git diff -- sample-app/test/pricing.test.mjs
```

`docs written: 5, tests edited: 6`. Scroll the diff: every edit is a `taxRate` → `taxPercent` call
site, and the assertions *beside* them are untouched — the test-mender leaves a judgement call
unresolved rather than guessing. Point at `sample-app/docs/modules/shipping.md`, a page for a module
that did not exist this morning.

### 1:15 — the program breaks, and the watcher reports it (35s)

```bash
npm run demo:orders           # the nightly batch
```

It fails on all three orders: `pricing rule taxRate is missing from the defaults`. Say what that is —
the refactor renamed the rule and forgot `invoice.mjs`. Nobody staged this failure.

```bash
npm run demo:watcher          # reads the log that batch just wrote
cat sample-app/incidents/*/note.md
cat sample-app/incidents/*/review.md
npm run demo:review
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
npm run shift:report
npm run shift:evidence       # and commit evidence/<session>/ so the log is on GitHub too
```

Point at `elapsedHours`, `cycles`, `resumes: 1` and `heldForSixHours: true`, then scroll the log it
prints underneath: `session.started`, the duty cycles, `session.resumed` where you killed it, and
`session.finished`. The hours are counted out of the log, not asserted.

### 2:45 — the quality gate (10s)

Show the green **SonarQube quality gate** job on the latest push to `main` in the Actions tab, and
the project on SonarQube Cloud beside it. Say that CI runs the project's own `npm run sonar -- --wait`,
so a failing gate fails the build.

### 2:55 — close (5s)

```bash
npm run check                 # lint, then 78 tests — no API key, no network
```

---

## If you have thirty seconds spare

```bash
npm run drill watcher                        # the same plug-pull, on the watcher pipeline
npm run watcher:approve -- <incident>        # approve the drafted fix; it lands uncommitted
git diff -- sample-app/test                  # read it before it becomes history
```

## Starting over

The day is four commits and the night writes into ignored folders, so a second take is:

```bash
git reset --hard <the commit before demo:day>
git clean -fdx -- sample-app
node src/keeper/overnight.mjs init sample-app && npm run demo:keeper
```
