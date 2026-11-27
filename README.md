# Diff two texts faster

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/arash2105/diff-speed-fast/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/arash2105/diff-speed-fast/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A fast drop-in for makefun-diff 1.0.0: `solve.js` returns byte-identical
patches, several times faster than the reference.

An entry for the [make.fun bounty "Diff two texts faster"](https://make.fun/bounty/diff-speed-01-run-20261126).

## How it works

The reference runs Myers's greedy search while carrying a heap-allocated
path object for every cell it visits (about D^2/2 cells, D ~ 3800 on the
practice set). That allocation is the whole cost.

This module runs the exact same search, with the exact same decisions
(furthest into the old text; deletion wins a tie; no move past either text's
end; no edge pruning; every equal run followed to its end), but keeps no
objects in the hot loop:

- Lines are hashed to integer ids once per call, so the inner loop compares
  ints, never strings.
- The furthest-reaching x of every (d, k) is kept in flat per-distance
  layers, so the search can be replayed backwards.
- The edit script is rebuilt by walking back from the endpoint and
  re-applying the reference's choice rule at every step, so the runs are
  identical to the reference's.
- The patch is rendered with the reference's own hunk rules (3 lines of
  context, runs at most 6 kept lines apart share a hunk, `%` after a final
  line with no newline).

Nothing is cached between calls: every `run(input)` is self-contained.

## Files

- `solve.js` — the fast implementation (ES module, exports `run(input)`).
- `main.ts` — the driver the harness runs (`node /bot/main.ts`).
- `README.md` — this file.
- `.gitignore` — local-only ignores.

## Test

```sh
MAKEFUN_INPUT_DIR=../diff-speed-01-run-20261126-kit/diff-speed-01-run-20261126-kit/practice/input \
MAKEFUN_OUTPUT_DIR=/tmp/diff-out node main.ts
```

then compare `/tmp/diff-out/answers.json` with the kit's
`practice/reference/expected.json` (same answers, same order).
