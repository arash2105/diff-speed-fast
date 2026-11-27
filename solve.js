// Fast drop-in for makefun-diff 1.0.0.
//
// The reference (makefun-diff, derived from jsdiff 9.0.0) runs Myers's greedy
// search while carrying a heap-allocated path object for every cell it visits
// (about D^2/2 cells, D ~ 3800 on the practice set). That allocation is the
// whole cost: the search itself is just integer work.
//
// This module runs the exact same search, with the exact same decisions, but
// keeps no objects in the hot loop:
//
//   - Lines are hashed to integer ids once per call, so the inner loop
//     compares ints, never strings.
//   - The furthest-reaching x of every (d, k) is kept in flat typed arrays,
//     one layer per edit distance d, so the search can be replayed backwards.
//   - The edit script is rebuilt by walking back from the endpoint and
//     re-applying the reference's choice rule at every step (furthest into
//     the old text; deletion wins a tie), so the runs are identical.
//   - The patch is then rendered with the reference's own hunk rules.
//
// Nothing is cached between calls: every run(input) is self-contained.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  // Hash the middle lines to integer ids (one Map for both texts in this call).
  const middleOld = n - prefix - suffix;
  const middleNew = m - prefix - suffix;
  const ids = new Map();
  const ai = new Int32Array(middleOld);
  const bi = new Int32Array(middleNew);
  let nextId = 1;
  for (let i = 0; i < middleOld; i++) {
    const line = a[prefix + i];
    let id = ids.get(line);
    if (id === undefined) { id = nextId++; ids.set(line, id); }
    ai[i] = id;
  }
  for (let j = 0; j < middleNew; j++) {
    const line = b[prefix + j];
    let id = ids.get(line);
    if (id === undefined) { id = nextId++; ids.set(line, id); }
    bi[j] = id;
  }

  const runs = editRuns(ai, bi, middleOld, middleNew);
  if (prefix > 0) runs.unshift([KEEP, prefix]);
  if (suffix > 0) runs.push([KEEP, suffix]);
  return renderPatch(a, b, n, m, runs);
}

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/**
 * The runs of the edit script of ai into bi: [kind, count] pairs in order.
 *
 * This is the reference's greedy search, step for step. Positions are counts
 * of lines consumed: x old lines and y = x - k new lines on diagonal k.
 * layers[d] holds, for every k in [-d, d] step 2, the furthest x a path of d
 * edits reaches on k, or undefined when no path of d edits sits on k.
 * A layer is stored as a plain array (a hole reads as undefined) so nothing
 * is filled in advance.
 */
function editRuns(ai, bi, n, m) {
  const layers = [];

  // d = 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < n && y < m && ai[x] === bi[y]) { x++; y++; }
  layers.push([x]);
  if (x >= n && y >= m) return x > 0 ? [[KEEP, x]] : [];

  let foundD = -1;
  let foundK = 0;
  outer:
  for (let d = 1; d <= n + m; d++) {
    const prev = layers[d - 1];
    const layer = new Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      const prevDel = readAt(prev, k - 1, d - 1);
      const prevIns = readAt(prev, k + 1, d - 1);
      // A move past the end of either text is no candidate.
      const canDelete = prevDel !== undefined && prevDel < n;
      const canInsert = prevIns !== undefined && (prevIns - (k + 1)) < m;
      if (!canDelete && !canInsert) continue;
      // The candidate further into the old text, and the deletion when both
      // reach the same point: deletion's x is prevDel + 1, insertion's is
      // prevIns, so deletion wins when prevDel + 1 >= prevIns.
      let xx;
      let yy;
      if (canDelete && (!canInsert || prevDel + 1 >= prevIns)) {
        xx = prevDel + 1;
        yy = xx - k;
      } else {
        xx = prevIns;
        yy = xx - k;
      }
      // Follow every run of lines equal in both as far as it goes.
      if (xx < n && yy < m && ai[xx] === bi[yy]) {
        do { xx++; yy++; } while (xx < n && yy < m && ai[xx] === bi[yy]);
      }
      layer[k + d] = xx;
      if (xx === n && yy === m) { foundD = d; foundK = k; layers.push(layer); break outer; }
    }
    layers.push(layer);
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk back from the endpoint, re-applying the same choice rule, and
  // collect the runs in reverse.
  const reversed = [];
  let cx = n;
  let cy = m;
  let ck = foundK;
  for (let d = foundD; d >= 1; d--) {
    const prev = layers[d - 1];
    const prevDel = readAt(prev, ck - 1, d - 1);
    const prevIns = readAt(prev, ck + 1, d - 1);
    const canDelete = prevDel !== undefined && prevDel < n;
    const canInsert = prevIns !== undefined && (prevIns - (ck + 1)) < m;
    let px;
    let py;
    let kind;
    if (canDelete && (!canInsert || prevDel + 1 >= prevIns)) {
      px = prevDel;
      py = px - (ck - 1);
      kind = DELETE;
    } else {
      px = prevIns;
      py = px - (ck + 1);
      kind = INSERT;
    }
    // After the step the path stands one line past (px, py); the snake
    // between there and (cx, cy) is kept lines.
    const stepX = kind === DELETE ? px + 1 : px;
    const snake = cx - stepX;
    if (snake > 0) pushRun(reversed, KEEP, snake);
    pushRun(reversed, kind, 1);
    cx = px;
    cy = py;
    ck = kind === DELETE ? ck - 1 : ck + 1;
  }
  if (cx > 0) pushRun(reversed, KEEP, cx);
  reversed.reverse();
  const runs = [];
  for (const r of reversed) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  return runs;
}

/** layers[d]'s value on diagonal k, or undefined when no path sits there. */
function readAt(layer, k, d) {
  const i = k + d;
  if (i < 0 || i >= layer.length) return undefined;
  return layer[i];
}

function pushRun(reversed, kind, count) {
  const last = reversed[reversed.length - 1];
  if (last !== undefined && last[0] === kind) last[1] += count;
  else reversed.push([kind, count]);
}

/** The patch of the runs, with the reference's hunk rules. */
function renderPatch(a, b, n, m, runs) {
  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}
