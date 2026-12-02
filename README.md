# Nonogram solver

A deterministic nonogram (paint-by-numbers) solver in a single file, `main.ts`.
One run answers a whole set of 10 puzzles.

## Algorithm

1. **Exact line solving.** Each row and column is solved by forward/backward
   dynamic programming over block placements; cells forced the same way by
   every consistent placement are fixed. Results are memoised per puzzle on
   (clue, line state). Lines are propagated to a fixed point.
2. **Single-cell probing at the root.** Each unknown cell is tried both ways
   with line solving; a value that contradicts is ruled out, and cells both
   trials agree on are adopted (agreement is read off the trials' changed-cell
   lists, never a whole-grid scan).
3. **Depth-first search.** At a stuck node it branches on the whole placement
   of the most constrained line (falling back to a single cell when that line
   has too many placements).

The search is bounded by a deterministic work budget (line solves plus
enumerated placements, 800,000 per puzzle), never by the wall clock: no clock
is read and there is no randomness, so two runs write the same bytes. Unknown
cells are written as `.`. Every answer is verified against its row and column
clues before it is accepted as solved. Output files are written world-readable
(`0644`, directories `0755`).

## Running

Requires Node 22 or later (TypeScript types are stripped natively).

```sh
node main.ts
```

It reads each instance from `/input/<id>/puzzle.txt` and writes
`/output/<id>/solution.txt` (one line per row, `#` for filled, `.` for empty),
creating `/output/<id>/` itself. The directories can be overridden with
`MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`; `NONO_DEBUG=1` prints per-instance
`solved` / `work` to stderr.

## Local score

Graded with the kit's local grader on the practice set
(`node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process`):

- **600,000 points** — 6 of 10 instances solved (i001–i006), all 10 answered
- House baseline `line-guess 1.0.0`: 200,000 points (3x below this entry)
- Wall time about 15 seconds for the whole set (budget: 60 seconds)

## License

MIT. See `LICENSE`.
