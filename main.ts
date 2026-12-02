// Nonogram solver: exact line propagation, probing, plus depth-first search.
//
// A line (one row or column) is solved exactly with two small dynamic
// programs over its block clues: a forward pass that says, for every prefix
// and block count, whether the prefix can end in a gap or exactly at a block
// end, and a symmetric backward pass. From those two tables every cell's two
// possibilities (filled / empty) are decided without enumerating placements.
// Propagation repeats that over all rows and columns until nothing changes.
// Probing tries both values of an unknown cell with propagation: a value
// that contradicts is ruled out, so the other is forced, and any cell both
// trials force the same way is forced unconditionally. When propagation
// and probing stall, the search branches on the line with the fewest unknown
// cells: if it has few completions it tries each whole-line placement,
// otherwise it picks one cell by lookahead (both values tried, the cell
// whose trials propagate furthest wins) and tries it filled, then empty.
//
// The search is cut off by a fixed count of work units, never by the clock,
// so two runs on the same set print the same bytes. An unsolved puzzle is
// still answered in the stated format (unknowns written empty) so the entry
// keeps every instance answered.
//
// Plain JavaScript in main.ts: Node 22 runs it as it is, no dependencies.
// Usage (the grader runs `node /bot/main.ts` with /input and /output):
//   MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const EMPTY = 1;
const FILLED = 2;

// Work budget for the whole set, counted in line solves. Deterministic:
// the same puzzles always spend the same work and print the same answers.
const TOTAL_WORK = 400000;
let workLeft = TOTAL_WORK;

// ---------------------------------------------------------------------------
// Line solver (scratch buffers live on the Puzzle, reused across calls)
// ---------------------------------------------------------------------------

class LineSolver {
  constructor(maxN, maxM) {
    this.stride = maxM + 1;
    const size = (maxN + 1) * (maxM + 1);
    this.P0 = new Uint8Array(size);
    this.P1 = new Uint8Array(size);
    this.S0 = new Uint8Array(size);
    this.S1 = new Uint8Array(size);
    this.C0 = new Float64Array(size);
    this.C1 = new Float64Array(size);
    this.noFill = new Int32Array(maxN + 1);
    this.canFill = new Uint8Array(maxN);
    this.known = new Uint8Array(maxN);
    this.forced = new Uint8Array(maxN);
  }

  // Solve one line exactly. `known` holds UNKNOWN/EMPTY/FILLED per cell,
  // `blocks` the clue lengths. Returns false on contradiction, else fills
  // this.forced per cell with UNKNOWN or the forced EMPTY/FILLED value.
  solve(known, blocks) {
    const n = known.length;
    const m = blocks.length;
    const W = this.stride;
    const { P0, P1, S0, S1, noFill, canFill, forced } = this;
    for (let i = 0; i < n; i++) noFill[i + 1] = noFill[i] + (known[i] === EMPTY ? 1 : 0);
    const fits = (s, len) => s + len <= n && noFill[s + len] - noFill[s] === 0;

    P0.fill(0, 0, (n + 1) * W);
    P1.fill(0, 0, (n + 1) * W);
    P0[0] = 1;
    for (let i = 1; i <= n; i++) {
      const gapOk = known[i - 1] !== FILLED;
      for (let k = 0; k <= m; k++) {
        P0[i * W + k] = gapOk && (P0[(i - 1) * W + k] || P1[(i - 1) * W + k]) ? 1 : 0;
        let w = 0;
        if (k > 0) {
          const len = blocks[k - 1];
          if (i >= len && fits(i - len, len) && P0[(i - len) * W + (k - 1)]) w = 1;
        }
        P1[i * W + k] = w;
      }
    }

    S0.fill(0, 0, (n + 1) * W);
    S1.fill(0, 0, (n + 1) * W);
    S0[n * W + m] = 1;
    for (let i = n - 1; i >= 0; i--) {
      const gapOk = known[i] !== FILLED;
      for (let k = 0; k <= m; k++) {
        S0[i * W + k] = gapOk && (S0[(i + 1) * W + k] || S1[(i + 1) * W + k]) ? 1 : 0;
        let w = 0;
        if (k < m) {
          const len = blocks[k];
          if (fits(i, len) && S0[(i + len) * W + (k + 1)]) w = 1;
        }
        S1[i * W + k] = w;
      }
    }

    if (!P0[n * W + m] && !P1[n * W + m]) return false;

    canFill.fill(0, 0, n);
    for (let k = 0; k < m; k++) {
      const len = blocks[k];
      for (let s = 0; s + len <= n; s++) {
        if (fits(s, len) && P0[s * W + k] && S0[(s + len) * W + (k + 1)]) {
          for (let i = s; i < s + len; i++) canFill[i] = 1;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      let canEmpty = 0;
      for (let k = 0; k <= m; k++) {
        // After the gap cell i, the suffix may continue with more gaps or
        // start block k right at i+1.
        if ((P0[i * W + k] || P1[i * W + k]) && (S0[(i + 1) * W + k] || S1[(i + 1) * W + k])) { canEmpty = 1; break; }
      }
      if (!canFill[i] && !canEmpty) return false;
      forced[i] = canFill[i] ? (canEmpty ? UNKNOWN : FILLED) : EMPTY;
    }
    return true;
  }

  // Count the completions of a line, capped at `cap`. Same recurrences as
  // solve, with counts instead of booleans.
  count(known, blocks, cap) {
    const n = known.length;
    const m = blocks.length;
    const W = this.stride;
    const { C0, C1, noFill } = this;
    for (let i = 0; i < n; i++) noFill[i + 1] = noFill[i] + (known[i] === EMPTY ? 1 : 0);
    const fits = (s, len) => s + len <= n && noFill[s + len] - noFill[s] === 0;
    C0.fill(0, 0, (n + 1) * W);
    C1.fill(0, 0, (n + 1) * W);
    C0[0] = 1;
    for (let i = 1; i <= n; i++) {
      const gapOk = known[i - 1] !== FILLED;
      for (let k = 0; k <= m; k++) {
        C0[i * W + k] = gapOk ? Math.min(cap, C0[(i - 1) * W + k] + C1[(i - 1) * W + k]) : 0;
        let w = 0;
        if (k > 0) {
          const len = blocks[k - 1];
          if (i >= len && fits(i - len, len)) w = C0[(i - len) * W + (k - 1)];
        }
        C1[i * W + k] = w;
      }
    }
    return Math.min(cap, C0[n * W + m] + C1[n * W + m]);
  }
}

// Enumerate every full placement of a line (cells: FILLED where a block
// sits, EMPTY elsewhere), honouring the known cells. Call only when the
// completion count is small.
function enumeratePlacements(known, blocks, out) {
  const n = known.length;
  const m = blocks.length;
  const noEmpty = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) noEmpty[i + 1] = noEmpty[i] + (known[i] === FILLED ? 1 : 0);
  const noFill = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) noFill[i + 1] = noFill[i] + (known[i] === EMPTY ? 1 : 0);
  const gapOk = (a, b) => noEmpty[b] - noEmpty[a] === 0;
  const blockOk = (s, len) => s + len <= n && noFill[s + len] - noFill[s] === 0;
  const suffixLen = new Int32Array(m + 1);
  for (let k = m - 1; k >= 0; k--) suffixLen[k] = suffixLen[k + 1] + blocks[k];
  const assign = new Uint8Array(n).fill(EMPTY);
  const place = (k, pos) => {
    // The cell just before pos is the mandatory gap after the previous
    // block: it must be emptyable.
    if (k > 0 && known[pos - 1] === FILLED) return;
    if (k === m) {
      // pos can be n+1 when the last block ends exactly at the line end:
      // there is no trailing gap cell then, so it is trivially fine.
      if (pos > n || gapOk(pos, n)) out.push(assign.slice());
      return;
    }
    const len = blocks[k];
    const last = n - suffixLen[k] - (m - 1 - k);
    for (let s = pos; s <= last; s++) {
      if (!gapOk(pos, s) || !blockOk(s, len)) continue;
      for (let i = s; i < s + len; i++) assign[i] = FILLED;
      place(k + 1, s + len + 1);
      for (let i = s; i < s + len; i++) assign[i] = EMPTY;
    }
  };
  place(0, 0);
}

// ---------------------------------------------------------------------------
// Whole-grid solver
// ---------------------------------------------------------------------------

class Puzzle {
  constructor(w, h, rows, cols) {
    this.w = w;
    this.h = h;
    this.rows = rows;
    this.cols = cols;
    this.grid = new Uint8Array(w * h);
    let maxM = 0;
    for (const b of rows) maxM = Math.max(maxM, b.length);
    for (const b of cols) maxM = Math.max(maxM, b.length);
    this.ls = new LineSolver(Math.max(w, h), maxM);
    this.rowDirty = new Uint8Array(h);
    this.colDirty = new Uint8Array(w);
    this.propForced = 0; // cells the last propagate() call forced
    // Line ids for seeding a propagation: row r is r, column c is h+c.
    this.allRowIds = Array.from({ length: h }, (_, r) => r);
    this.allColIds = Array.from({ length: w }, (_, c) => h + c);
  }

  // Propagate line solving over the grid until nothing changes. `seeds` is
  // an optional list of line ids to start dirty (row r is r, column c is
  // h+c); without it every line starts dirty. Returns false on contradiction.
  propagate(grid, seeds) {
    const { w, h, ls, rowDirty, colDirty } = this;
    rowDirty.fill(0);
    colDirty.fill(0);
    const stack = [];
    if (seeds) {
      for (const id of seeds) {
        if (id < h) { if (!rowDirty[id]) { rowDirty[id] = 1; stack.push(id); } }
        else if (!colDirty[id - h]) { colDirty[id - h] = 1; stack.push(id); }
      }
    } else {
      for (let r = 0; r < h; r++) { rowDirty[r] = 1; stack.push(r); }
      for (let c = 0; c < w; c++) { colDirty[c] = 1; stack.push(h + c); }
    }
    const { known, forced } = ls;
    this.propForced = 0;
    while (stack.length) {
      const id = stack.pop();
      if (workLeft <= 0) return true; // budget spent: stop, keep the grid as is
      if (id < h) {
        if (!rowDirty[id]) continue;
        rowDirty[id] = 0;
        const r = id;
        for (let c = 0; c < w; c++) known[c] = grid[r * w + c];
        workLeft--;
        if (!ls.solve(known.subarray(0, w), this.rows[r])) return false;
        for (let c = 0; c < w; c++) {
          if (forced[c] !== UNKNOWN && grid[r * w + c] === UNKNOWN) {
            grid[r * w + c] = forced[c];
            this.propForced++;
            if (!colDirty[c]) { colDirty[c] = 1; stack.push(h + c); }
          }
        }
      } else {
        const c = id - h;
        if (!colDirty[c]) continue;
        colDirty[c] = 0;
        for (let r = 0; r < h; r++) known[r] = grid[r * w + c];
        workLeft--;
        if (!ls.solve(known.subarray(0, h), this.cols[c])) return false;
        for (let r = 0; r < h; r++) {
          if (forced[r] !== UNKNOWN && grid[r * w + c] === UNKNOWN) {
            grid[r * w + c] = forced[r];
            this.propForced++;
            if (!rowDirty[r]) { rowDirty[r] = 1; stack.push(r); }
          }
        }
      }
    }
    return true;
  }

  isComplete(grid) {
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return false;
    return true;
  }

  unknowns(grid) {
    let u = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) u++;
    return u;
  }

  // Verify a full grid against every clue (cheap final check).
  verifies(grid) {
    const { w, h } = this;
    const matches = (line, len, blocks) => {
      let k = 0;
      let run = 0;
      for (let i = 0; i < len; i++) {
        if (line[i] === FILLED) run++;
        else if (run > 0) {
          if (k >= blocks.length || blocks[k] !== run) return false;
          k++;
          run = 0;
        }
      }
      if (run > 0) {
        if (k >= blocks.length || blocks[k] !== run) return false;
        k++;
      }
      return k === blocks.length;
    };
    const line = new Uint8Array(Math.max(w, h));
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) line[c] = grid[r * w + c];
      if (!matches(line, w, this.rows[r])) return false;
    }
    for (let c = 0; c < w; c++) {
      for (let r = 0; r < h; r++) line[r] = grid[r * w + c];
      if (!matches(line, h, this.cols[c])) return false;
    }
    return true;
  }

  // Probing: try both values of unknown cells with propagation. A value
  // that contradicts forces the other, and any cell both trials force to
  // the same value is forced unconditionally. Repeats until a full pass
  // forces nothing or the work budget runs out. Returns false on
  // contradiction. `maxCells` caps how many cells one call probes.
  probe(grid, maxPasses, maxCells) {
    const { w, h } = this;
    for (let pass = 0; pass < maxPasses; pass++) {
      let forcedAny = false;
      let probed = 0;
      for (let idx = 0; idx < grid.length; idx++) {
        if (grid[idx] !== UNKNOWN) continue;
        if (probed >= maxCells || workLeft <= 0) return true;
        probed++;
        const r = (idx / w) | 0;
        const c = idx % w;
        const trialF = grid.slice();
        trialF[idx] = FILLED;
        const okF = this.propagate(trialF, [r, h + c]);
        if (workLeft <= 0) return true;
        const trialE = grid.slice();
        trialE[idx] = EMPTY;
        const okE = this.propagate(trialE, [r, h + c]);
        if (workLeft <= 0) return true;
        if (!okF && !okE) return false;
        if (!okF || !okE) {
          grid[idx] = !okF ? EMPTY : FILLED;
          if (!this.propagate(grid, [r, h + c])) return false;
          forcedAny = true;
          continue;
        }
        // Both trials consistent: cells forced the same way in both are
        // forced no matter what this cell is.
        const forcedCells = [];
        for (let j = 0; j < grid.length; j++) {
          if (grid[j] === UNKNOWN && trialF[j] !== UNKNOWN && trialF[j] === trialE[j]) {
            forcedCells.push(j);
          }
        }
        if (forcedCells.length) {
          const seeds = [];
          for (const j of forcedCells) {
            grid[j] = trialF[j];
            const rr = (j / w) | 0;
            const cc = j % w;
            seeds.push(rr, h + cc);
          }
          if (!this.propagate(grid, seeds)) return false;
          forcedAny = true;
        }
      }
      if (!forcedAny) return true;
    }
    return true;
  }

  // Lookahead branching: try both values of a few unknown cells of the
  // branching line and measure how much each trial propagates. A trial
  // that contradicts forces the cell the other way; otherwise the cell
  // whose two trials both propagate furthest is the best branch: whichever
  // value it takes, the search learns the most. Returns {r, c} to branch
  // on, {r, c, v} to force, or null when no trial propagates anything.
  lookahead(grid, best) {
    const { w, h } = this;
    const cells = [];
    if (best.isRow) {
      for (let c = 0; c < w && cells.length < 16; c++) {
        if (grid[best.index * w + c] === UNKNOWN) cells.push([best.index, c]);
      }
    } else {
      for (let r = 0; r < h && cells.length < 16; r++) {
        if (grid[r * w + best.index] === UNKNOWN) cells.push([r, best.index]);
      }
    }
    let pick = null;
    let pickScore = -1;
    for (const [r, c] of cells) {
      let cascF = 0;
      let cascE = 0;
      let badF = false;
      let badE = false;
      for (const v of [FILLED, EMPTY]) {
        if (workLeft <= 0) return null;
        const trial = grid.slice();
        trial[r * w + c] = v;
        const ok = this.propagate(trial, [r, h + c]);
        if (!ok) {
          if (v === FILLED) badF = true; else badE = true;
        } else if (v === FILLED) cascF = this.propForced;
        else cascE = this.propForced;
      }
      if (badF && badE) return { r, c, contradiction: true };
      if (badF) return { r, c, v: EMPTY };
      if (badE) return { r, c, v: FILLED };
      const score = Math.min(cascF, cascE);
      if (score > pickScore) { pickScore = score; pick = { r, c }; }
    }
    return pickScore > 0 ? pick : null;
  }

  search(grid, depth, seeds) {
    // The parent grid was already propagated to a fixpoint, so only the
    // lines a branch changed need re-solving; seeding them keeps each
    // search node cheap instead of re-solving every line.
    for (;;) {
      if (!this.propagate(grid, seeds)) return null;
      if (this.isComplete(grid)) return this.verifies(grid) ? grid : null;
      if (workLeft <= 0) return null;
      // Probe at shallow depths: it often cracks the puzzle open. The
      // root probe must cover the whole grid: capping it to the first few
      // rows misses the cells that unlock the rest.
      if (depth === 0) {
        if (!this.probe(grid, 3, 100000)) return null;
        if (this.isComplete(grid)) return this.verifies(grid) ? grid : null;
        if (workLeft <= 0) return null;
      } else if (depth === 1) {
        if (!this.probe(grid, 2, 100000)) return null;
        if (this.isComplete(grid)) return this.verifies(grid) ? grid : null;
        if (workLeft <= 0) return null;
      }
      seeds = undefined;

      // Branch on the line with the fewest unknown cells.
      const { w, h, ls } = this;
      let best = null; // {isRow, index, unknowns, known}
      const known = ls.known;
      for (let r = 0; r < h; r++) {
        let u = 0;
        for (let c = 0; c < w; c++) {
          known[c] = grid[r * w + c];
          if (known[c] === UNKNOWN) u++;
        }
        if (u > 0 && (!best || u < best.unknowns)) {
          best = { isRow: true, index: r, unknowns: u, known: known.slice(0, w) };
        }
      }
      for (let c = 0; c < w; c++) {
        let u = 0;
        for (let r = 0; r < h; r++) {
          known[r] = grid[r * w + c];
          if (known[r] === UNKNOWN) u++;
        }
        if (u > 0 && (!best || u < best.unknowns)) {
          best = { isRow: false, index: c, unknowns: u, known: known.slice(0, h) };
        }
      }
      if (!best) return this.verifies(grid) ? grid : null;

      const blocks = best.isRow ? this.rows[best.index] : this.cols[best.index];
      const count = ls.count(best.known, blocks, 65);
      if (count > 1 && count <= 64) {
        // Try each whole-line placement in turn.
        const placements = [];
        enumeratePlacements(best.known, blocks, placements);
        for (const p of placements) {
          if (workLeft <= 0) return null;
          const next = grid.slice();
          if (best.isRow) {
            for (let c = 0; c < w; c++) next[best.index * w + c] = p[c];
          } else {
            for (let r = 0; r < h; r++) next[r * w + best.index] = p[r];
          }
          const found = this.search(
            next,
            depth + 1,
            // The placement set a whole line, so every crossing line has
            // changed cells and needs re-solving; the placed line itself
            // is already fully determined by the placement.
            best.isRow ? this.allColIds : this.allRowIds,
          );
          if (found) return found;
        }
        return null;
      }

      // Otherwise branch on one cell of that line, chosen by lookahead.
      const la = this.lookahead(grid, best);
      if (la && la.contradiction) return null;
      if (la && la.v !== undefined) {
        // A trial contradicted: the cell is forced, no branching needed.
        grid[la.r * w + la.c] = la.v;
        seeds = [la.r, this.h + la.c];
        continue;
      }
      let br;
      let bc;
      if (la) {
        br = la.r;
        bc = la.c;
      } else if (best.isRow) {
        br = best.index;
        bc = -1;
        for (let c = 0; c < w; c++) if (grid[br * w + c] === UNKNOWN) { bc = c; break; }
      } else {
        bc = best.index;
        br = -1;
        for (let r = 0; r < h; r++) if (grid[r * w + bc] === UNKNOWN) { br = r; break; }
      }
      for (const v of [FILLED, EMPTY]) {
        if (workLeft <= 0) return null;
        const next = grid.slice();
        next[br * w + bc] = v;
        const found = this.search(next, depth + 1, [br, this.h + bc]);
        if (found) return found;
      }
      return null;
    }
  }

  solve() {
    const grid = this.grid.slice();
    const found = this.search(grid, 0, undefined);
    if (found) return found;
    // Fallback: the propagated partial grid, unknowns written empty, so
    // the instance is still answered in the stated format.
    const out = grid.slice();
    for (let i = 0; i < out.length; i++) if (out[i] === UNKNOWN) out[i] = EMPTY;
    return out;
  }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const rows = [];
  const cols = [];
  for (let r = 0; r < h; r++) {
    const s = (lines[1 + r] || '').trim();
    rows.push(s === '' ? [] : s.split(/\s+/).map(Number));
  }
  for (let c = 0; c < w; c++) {
    const s = (lines[1 + h + c] || '').trim();
    cols.push(s === '' ? [] : s.split(/\s+/).map(Number));
  }
  return { w, h, rows, cols };
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    const { w, h, rows, cols } = parsePuzzle(
      readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8'),
    );
    const puzzle = new Puzzle(w, h, rows, cols);
    const solved = puzzle.solve();
    const lines = [];
    for (let r = 0; r < h; r++) {
      let row = '';
      for (let c = 0; c < w; c++) row += solved[r * w + c] === FILLED ? '#' : '.';
      lines.push(row);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), lines.join('\n') + '\n');
  }
}

main();
