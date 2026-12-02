// Nonogram solver: exact per-line constraint propagation (DP over block placements),
// single-cell probing at the root (cheap: trials report the cells they change,
// so agreement is read off the changed lists, never a whole-grid scan), and
// depth-first search branching on the whole placement of the most constrained
// line (falling back to a single cell when that line has too many placements).
// Deterministic: no clock, no randomness; a work counter (line solves plus
// enumerated placements) bounds the search, so two runs always write the same
// bytes. Unknown cells are written as '.'.
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Puzzle parsing. puzzle.txt: "W H", then H row-clue lines, then W column-clue
// lines. A clue line is space-separated block lengths; an empty line or "0"
// means no blocks.
// ---------------------------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.split('\n');
  const parts = lines[0].trim().split(/\s+/);
  const W = Number(parts[0]);
  const H = Number(parts[1]);
  const clue = (l) => {
    const t = (l === undefined ? '' : l).trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < H; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < W; x++) cols.push(clue(lines[1 + H + x]));
  return { W, H, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver. For one line (Int8Array of UNKNOWN/FILLED/EMPTY) and its
// clue, finds every cell forced the same way by all consistent placements.
// Returns { ok: false } on contradiction, else { ok: true, out } where out is
// an Int8Array with the forced values (UNKNOWN where the line stays open).
// Forward/backward DP over block placements; results are memoised per puzzle
// on (clue, line state) since the search re-solves the same lines often.
// ---------------------------------------------------------------------------
function makeLineSolver() {
  const cache = new Map();
  function solve(line, clue) {
    const key = clue.join(',') + '|' + line.join('');
    const hit = cache.get(key);
    if (hit) return hit;
    const res = solveRaw(line, clue);
    if (cache.size < 500000) cache.set(key, res);
    return res;
  }
  return solve;
}

function solveRaw(line, clue) {
  const L = line.length;
  const k = clue.length;
  const filledBefore = new Int32Array(L + 1);
  const emptyBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  // fwd[j * (L + 1) + i]: first j blocks fit inside cells [0, i).
  const W1 = L + 1;
  const fwd = new Uint8Array((k + 1) * W1);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] && line[i - 1] !== FILLED) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W1 + L]) return { ok: false };
  // bwd[j * (L + 2) + i]: blocks j..k-1 fit inside cells [i, L).
  const W2 = L + 2;
  const bwd = new Uint8Array((k + 1) * W2);
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
      else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }
  // Cells that can be empty: some split of the blocks around them.
  const canEmpty = new Uint8Array(L);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] && bwd[j * W2 + c + 1]) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // Cells that can be filled: some block placement covering them.
  const fillMark = new Int32Array(L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? !!fwd[s] : s >= 1 && line[s - 1] !== FILLED && !!fwd[j * W1 + s - 1];
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? !!bwd[k * W2 + e] : e < L && line[e] !== FILLED && !!bwd[(j + 1) * W2 + e + 1];
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  const out = new Int8Array(L);
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return { ok: false };
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return { ok: true, out };
}

// ---------------------------------------------------------------------------
// Placement enumeration for one line: every way to place its blocks
// consistent with the known cells, as arrays of block start positions.
// Stops after `cap` placements and reports whether it stopped early.
// ---------------------------------------------------------------------------
function enumeratePlacements(line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const filledBefore = new Int32Array(L + 1);
  const emptyBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  // Minimal length the blocks from j on need, separators included.
  const minLen = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) minLen[j] = minLen[j + 1] + clue[j] + (j + 1 < k ? 1 : 0);
  const out = [];
  const starts = new Int32Array(k);
  let capped = false;
  const rec = (j, pos) => {
    if (out.length >= cap) {
      capped = true;
      return;
    }
    if (j === k) {
      if (noFilled(pos, L)) out.push(Array.from(starts));
      return;
    }
    const len = clue[j];
    const last = L - minLen[j];
    for (let s = pos; s <= last; s++) {
      if (!noFilled(pos, s)) break;
      if (s > 0 && line[s - 1] === FILLED) continue;
      if (!noEmpty(s, s + len)) continue;
      // The cell right after this block is its separator: it must be empty
      // (unless the block ends the line). The next block's start loop does
      // not re-check it when it starts further right.
      if (s + len < L && line[s + len] === FILLED) continue;
      starts[j] = s;
      rec(j + 1, s + len + 1);
      if (capped) return;
    }
  };
  rec(0, 0);
  return { placements: out, capped };
}

// ---------------------------------------------------------------------------
// Solver state for one puzzle.
// ---------------------------------------------------------------------------
function makeCtx(puzzle, budget) {
  return {
    p: puzzle,
    grid: new Int8Array(puzzle.W * puzzle.H),
    work: 0,
    budget,
    solveLine: makeLineSolver(),
    rowBuf: new Int8Array(puzzle.W),
    colBuf: new Int8Array(puzzle.H),
  };
}

function lineClueOf(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function verifyPuzzle(p, grid) {
  const { W, H, rows, cols } = p;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClueOf(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = new Int8Array(H);
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!same(lineClueOf(col), cols[x])) return false;
  }
  return true;
}

// Propagate line solving to a fixed point. initRows/initCols are the lines to
// start from (all of them at the root). `changed`, when given, collects the
// indices of the cells this call sets. Returns 'solved' | 'stuck' |
// 'contradiction' | 'budget'. The grid is changed in place.
function propagate(ctx, grid, initRows, initCols, changed) {
  const { p } = ctx;
  const { W, H, rows, cols } = p;
  const rowQ = initRows.slice();
  const colQ = initCols.slice();
  const rowIn = new Uint8Array(H);
  const colIn = new Uint8Array(W);
  for (const y of rowQ) rowIn[y] = 1;
  for (const x of colQ) colIn[x] = 1;
  while (rowQ.length > 0 || colQ.length > 0) {
    while (rowQ.length > 0) {
      const y = rowQ.pop();
      rowIn[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        ctx.rowBuf[x] = grid[y * W + x];
        if (ctx.rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++ctx.work > ctx.budget) return 'budget';
      const r = ctx.solveLine(ctx.rowBuf, rows[y]);
      if (!r.ok) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (r.out[x] !== ctx.rowBuf[x]) {
          grid[y * W + x] = r.out[x];
          if (changed) changed.push(y * W + x);
          if (!colIn[x]) {
            colIn[x] = 1;
            colQ.push(x);
          }
        }
      }
    }
    while (colQ.length > 0) {
      const x = colQ.pop();
      colIn[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        ctx.colBuf[y] = grid[y * W + x];
        if (ctx.colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++ctx.work > ctx.budget) return 'budget';
      const r = ctx.solveLine(ctx.colBuf, cols[x]);
      if (!r.ok) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (r.out[y] !== ctx.colBuf[y]) {
          grid[y * W + x] = r.out[y];
          if (changed) changed.push(y * W + x);
          if (!rowIn[y]) {
            rowIn[y] = 1;
            rowQ.push(y);
          }
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyPuzzle(p, grid) ? 'solved' : 'contradiction';
}

function allRows(p) {
  return Array.from({ length: p.H }, (_, y) => y);
}
function allCols(p) {
  return Array.from({ length: p.W }, (_, x) => x);
}

// Probing: at a fixed point, try every unknown cell both ways with line
// solving; a value that contradicts is ruled out, cells both trials agree on
// are set. Agreement is read off the two trials' changed-cell lists, never a
// whole-grid scan. Repeats until a full pass moves nothing. Grid changed in
// place. Only called at the root.
function probe(ctx, grid) {
  const { p } = ctx;
  const { W } = p;
  for (let pass = 0; pass < 100; pass++) {
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (ctx.work > ctx.budget) return 'budget';
      const y = (cell / W) | 0;
      const x = cell % W;
      const chF = [];
      const gF = grid.slice();
      gF[cell] = FILLED;
      const rF = propagate(ctx, gF, [y], [x], chF);
      if (rF === 'solved') {
        grid.set(gF);
        return 'solved';
      }
      const chE = [];
      const gE = grid.slice();
      gE[cell] = EMPTY;
      const rE = propagate(ctx, gE, [y], [x], chE);
      if (rE === 'solved') {
        grid.set(gE);
        return 'solved';
      }
      if (ctx.work > ctx.budget) return 'budget';
      if (rF === 'contradiction' && rE === 'contradiction') return 'contradiction';
      if (rF === 'contradiction' || rE === 'contradiction') {
        grid.set(rF === 'contradiction' ? gE : gF);
        moved = true;
        continue;
      }
      if (rF === 'budget' || rE === 'budget') continue;
      // Both trials stalled: adopt the cells both set the same way.
      const agreed = [];
      for (const i of chF) {
        if (grid[i] === UNKNOWN && gE[i] !== UNKNOWN && gE[i] === gF[i]) agreed.push(i);
      }
      if (agreed.length > 0) {
        moved = true;
        const dr = [];
        const dc = [];
        const rSeen = new Uint8Array(p.H);
        const cSeen = new Uint8Array(p.W);
        for (const i of agreed) {
          grid[i] = gF[i];
          const yy = (i / W) | 0;
          const xx = i % W;
          if (!rSeen[yy]) {
            rSeen[yy] = 1;
            dr.push(yy);
          }
          if (!cSeen[xx]) {
            cSeen[xx] = 1;
            dc.push(xx);
          }
        }
        const r = propagate(ctx, grid, dr, dc);
        if (r === 'solved') return 'solved';
        if (r === 'contradiction') return 'contradiction';
        if (r === 'budget') return 'budget';
      }
    }
    if (!moved) return 'stuck';
  }
  return 'stuck';
}

// The most constrained line: the row or column with the fewest unknown cells.
// Returns { isRow, index, firstUnknown, placements } where placements is the
// list of consistent placements (at most CAP) or null when it has more.
function pickBranchLine(ctx, grid) {
  const { p } = ctx;
  const { W, H, rows, cols } = p;
  const CAP = 64;
  let best = null;
  let bestUnknown = Infinity;
  let bestFirst = -1;
  let bestLine = null;
  let bestClue = null;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestUnknown) {
      bestUnknown = n;
      best = { isRow: true, index: y };
      bestFirst = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestUnknown) {
      bestUnknown = n;
      best = { isRow: false, index: x };
      bestFirst = first;
    }
  }
  if (best === null) return null;
  if (best.isRow) {
    for (let x = 0; x < W; x++) ctx.rowBuf[x] = grid[best.index * W + x];
    bestLine = ctx.rowBuf;
    bestClue = rows[best.index];
  } else {
    for (let y = 0; y < H; y++) ctx.colBuf[y] = grid[y * W + best.index];
    bestLine = ctx.colBuf;
    bestClue = cols[best.index];
  }
  const { placements, capped } = enumeratePlacements(bestLine, bestClue, CAP + 1);
  ctx.work += placements.length;
  if (capped || placements.length > CAP || placements.length < 2) {
    return { ...best, firstUnknown: bestFirst, placements: null };
  }
  return { ...best, firstUnknown: bestFirst, placements };
}

// Apply one placement of a line to a grid copy: cells of the line become
// FILLED inside blocks, EMPTY outside them. Returns the dirty row/col lists
// the placement touches (just that one line, plus every crossing line).
function applyPlacement(p, grid, branch, starts) {
  const { W } = p;
  const clue = branch.isRow ? p.rows[branch.index] : p.cols[branch.index];
  const L = branch.isRow ? W : p.H;
  const line = new Int8Array(L).fill(EMPTY);
  for (let j = 0; j < clue.length; j++) {
    for (let t = 0; t < clue[j]; t++) line[starts[j] + t] = FILLED;
  }
  if (branch.isRow) {
    const y = branch.index;
    for (let x = 0; x < W; x++) grid[y * W + x] = line[x];
    return { rows: [y], cols: allCols(p) };
  }
  const x = branch.index;
  for (let y = 0; y < p.H; y++) grid[y * W + x] = line[y];
  return { rows: allRows(p), cols: [x] };
}

// Depth-first search. At a stuck node, branch on the whole placement of the
// most constrained line (falling back to a single cell when that line has too
// many placements). Returns true when grid holds a solution.
function dfs(ctx, grid, initRows, initCols, depth) {
  const st = propagate(ctx, grid, initRows, initCols);
  if (st === 'solved') return true;
  if (st !== 'stuck') return false;
  if (ctx.work > ctx.budget) return false;
  const branch = pickBranchLine(ctx, grid);
  if (branch === null) return false;
  if (branch.placements !== null) {
    for (const starts of branch.placements) {
      const g = grid.slice();
      const dirty = applyPlacement(ctx.p, g, branch, starts);
      if (dfs(ctx, g, dirty.rows, dirty.cols, depth + 1)) {
        grid.set(g);
        return true;
      }
      if (ctx.work > ctx.budget) return false;
    }
    return false;
  }
  const cell = branch.firstUnknown;
  const { W } = ctx.p;
  const y = (cell / W) | 0;
  const x = cell % W;
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    if (dfs(ctx, g, [y], [x], depth + 1)) {
      grid.set(g);
      return true;
    }
    if (ctx.work > ctx.budget) return false;
  }
  return false;
}

// Solve one puzzle. Returns { solved, work }.
function solvePuzzle(puzzle, budget) {
  const ctx = makeCtx(puzzle, budget);
  const grid = ctx.grid;
  let st = propagate(ctx, grid, allRows(puzzle), allCols(puzzle));
  if (st === 'solved') return { solved: true, work: ctx.work, grid };
  if (st === 'contradiction' || st === 'budget') return { solved: false, work: ctx.work, grid };
  const pr = probe(ctx, grid);
  if (pr === 'solved') return { solved: true, work: ctx.work, grid };
  if (pr === 'contradiction') return { solved: false, work: ctx.work, grid };
  if (ctx.work > ctx.budget) return { solved: false, work: ctx.work, grid };
  const ok = dfs(ctx, grid, allRows(puzzle), allCols(puzzle), 0);
  return { solved: ok, work: ctx.work, grid };
}

// ---------------------------------------------------------------------------
// Driver: one run answers every instance under /input (or MAKEFUN_INPUT_DIR),
// writing /output/<id>/solution.txt (or MAKEFUN_OUTPUT_DIR).
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const DEBUG = process.env.NONO_DEBUG === '1';
// Deterministic work budget per puzzle, in line solves plus placements.
// No clock is read. The six smaller practice puzzles settle far below this;
// the four big random ones cannot be cracked by systematic search at any
// budget that fits the wall, so the budget caps their burn and keeps the
// whole set well inside 60 s.
const BUDGET_PER_PUZZLE = 800000;

for (const id of readdirSync(I).sort()) {
  let puzzle;
  try {
    puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  } catch {
    continue;
  }
  let grid;
  let solved = false;
  let work = 0;
  try {
    const r = solvePuzzle(puzzle, BUDGET_PER_PUZZLE);
    grid = r.grid;
    solved = r.solved;
    work = r.work;
  } catch {
    grid = new Int8Array(puzzle.W * puzzle.H);
  }
  if (DEBUG) {
    process.stderr.write(id + ' solved=' + solved + ' work=' + work + '\n');
  }
  const out = [];
  for (let y = 0; y < puzzle.H; y++) {
    let row = '';
    for (let x = 0; x < puzzle.W; x++) row += grid[y * puzzle.W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
  // Outputs are collected by another user: leave them world-readable
  // whatever the sandbox umask is (file 0644, directory 0755).
  chmodSync(join(O, id), 0o755);
  chmodSync(join(O, id, 'solution.txt'), 0o644);
}
