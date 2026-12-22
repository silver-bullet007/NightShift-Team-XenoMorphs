# The sample app

A small ordering service: a product catalogue, pricing rules, invoices, and a batch run that prices
a night's orders. It is deliberately ordinary.

**This is not part of the agents.** It is the codebase they work *on* — the thing a team pushes
changes to during the day, so the night shift has real work waiting for it:

| the agents' work | what in here gives them it |
| --- | --- |
| documentation to write | `src/` modules with real exports, and a new one arriving mid-day |
| unit tests to mend | `test/` asserts the `defaults` keys and the exports one by one, so renaming either breaks it |
| an incident to triage | `src/service.mjs` records every failure to a run log the watcher reads |

```bash
npm run demo:test      # the app's own suite
npm run demo:orders    # price tonight's orders; writes sample-app/runs/<stamp>__orders/
```

## Why the failure is a real one

`buildInvoice` checks every pricing rule it needs *by name* before it uses one, so a rule that was
renamed upstream fails with the name of the missing rule instead of quietly invoicing `NaN`. The
batch records that failure as `workflow.step.failed` against the operation that threw —
`buildInvoice` — which is why the analyst agent can name the source file responsible rather than
guessing.

That is what `npm run demo:day` arranges: push 2 renames `taxRate` to `taxPercent` in the pricing
rules and leaves `invoice.mjs` asking for the old name, exactly as a real refactor forgets a caller.

## What is and is not tracked here

`src/`, `test/` and `docs/` are tracked — `docs/` because the pages the doc-keeper writes are the
deliverable. `runs/`, `incidents/` and `.nightshift/` are ignored: they are one host's logs, staged
proposals and saved progress.
