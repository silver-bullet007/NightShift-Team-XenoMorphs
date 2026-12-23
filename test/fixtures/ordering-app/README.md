# The ordering app, as the day's pushes expect to find it

A pristine copy of `sample-app/src`, frozen. Nothing writes here.

`test/traffic.test.mjs` and `test/supervisor.test.mjs` drive the day's eight pushes
(`src/nightshift/pushes.mjs`) against a checkout and assert what each one does: a module appears,
a pricing rule is renamed, the program breaks, a later push repairs it. Every one of those
assertions depends on starting from an app **none of the pushes has been applied to yet**.

They used to copy `sample-app/` itself, which is the live demo workload — the shift commits those
same pushes to it overnight, the doc-keeper writes pages into it and the test-mender edits its
tests. The first real six-hour run therefore broke seven tests, for the entirely correct reason
that the agents had done their job. A fixture cannot be a directory something else is allowed to
change.

So this is the snapshot, and `sample-app/` is free to be the living thing. When a push in
`pushes.mjs` stops matching, it is this copy that needs updating with it — the tests will say so by
failing with "the snippet this push replaces is not there".
