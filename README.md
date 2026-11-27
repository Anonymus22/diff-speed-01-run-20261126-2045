# Diff Speed: Myers, faster

[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Anonymus22/diff-speed-01-run-20261126-2045/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Anonymus22/diff-speed-01-run-20261126-2045/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: the same Myers line diff, byte for byte,
with the same patch format, running several times faster.

How it gets there: lines are never materialised as strings -- each text is scanned
once and each line is reduced to a 32-bit hash plus its length, so line equality in
the search is two integer compares (a hash match is verified exactly against the
raw text, so a collision can never change an answer). Myers's greedy search runs
over `Int32Array` V snapshots, one row per edit depth, with no object allocated per
step, and the edit script is recovered by walking the snapshots backwards with the
same tie-break the forward search used (deletion preferred). The patch is built
straight from the raw texts.

`run(input)` in `solve.js` takes `{ old, new }` and returns makefun-diff's patch
as one string; `main.ts` is the harness driver. Dependency-free, plain ES module,
no I/O, no network.
