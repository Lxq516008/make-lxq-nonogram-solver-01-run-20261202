# Linework — a nonogram solver

[![Nonogram solver](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Lxq516008/make-lxq-nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Lxq516008/make-lxq-nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A solver for make.fun's `nonogram-solver-01-run-20261202`: it reads every
`/input/<id>/puzzle.txt` (width, height, then the block lengths of every row
and column) and writes the solved grid to `/output/<id>/solution.txt`.
Node 22, no dependencies:

    node main.ts

## How it works

- **Exact line solving.** Each row and column is solved with two small
  dynamic programs over its block clues: a forward pass that says, for every
  prefix and block count, whether the prefix can end in a gap or exactly at a
  block end, and a symmetric backward pass. From those two tables every
  cell's two possibilities (filled / empty) are decided without enumerating
  placements, and any cell with only one possibility is forced. Propagation
  repeats this over all rows and columns until nothing changes.
- **Probing.** When propagation stalls, both values of an unknown cell are
  tried with propagation: a value that contradicts is ruled out, so the
  other is forced. This is what cracks the large puzzles, where line solving
  alone forces almost nothing at the start.
- **Search.** When probing stalls too, the search branches on the line with
  the fewest unknown cells: if it has few completions it tries each
  whole-line placement, otherwise it tries one cell filled, then empty.

The search is cut off by a fixed count of work units (line solves), never by
the clock, so two runs on the same set print the same bytes. A puzzle the
search cannot finish is still answered in the stated format (unknowns written
empty), so the entry keeps every instance answered.

## Practice score

On the kit's practice set the solver answers all 10 puzzles in the stated
format and solves 6 of them (i001–i006), for a practice score of **600,000**.
The house baseline, line-guess 1.0.0, scores 200,000 there: it solves only
i001 and i003. The four 60–70 puzzles (i007–i010) resist this solver: line
solving forces almost nothing on them, and probing and search do not crack
them inside the work budget. The whole set runs in about 12 seconds locally,
well inside the 60-second wall budget.
