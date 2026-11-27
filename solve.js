// Diff Speed: a faster drop-in for makefun-diff 1.0.0.
//
// The same answer, byte for byte: the common prefix of lines is kept, then the
// common suffix of the lines left; between them Myers's greedy search from the
// first lines, keeping on each diagonal the path reaching furthest into the old
// text, the deletion preferred when a deletion and an insertion reach the same
// point, never moving past either text's end, pruning no edge diagonal, and
// following every run of lines equal in both as far as it goes; the first path
// to reach both ends is the script. The patch is then built exactly as
// makefun-diff 1.0.0 builds it: header line, hunks with 3 context lines, runs
// at most 6 kept lines apart sharing a hunk, "%" after a line with no newline.
//
// What is faster here, and why:
// - Lines are never materialised as strings. Each text is scanned once with
//   indexOf('\n') and each line is reduced to one 32-bit FNV-1a hash plus its
//   length; line equality in the search is two integer compares. A hash match
//   is verified exactly against the raw texts (slice compare), so a hash
//   collision can never change an answer.
// - Myers runs over Int32Array V snapshots, one row per edit depth, with no
//   object allocated per step; the edit script is recovered by walking the
//   snapshots backwards, replaying the same tie-break the forward search used.
//   The snapshot buffer is shared across cases as scratch (no result is ever
//   carried from one case to the next), so each case does not re-allocate and
//   re-fault tens of megabytes.
// - The patch is built from the raw texts with array push + join, no per-line
//   string copies beyond the lines the patch itself prints.
//
// Plain ASCII, dependency-free, ES module, no I/O, no network.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;
const FORMAT = 'makefun-diff/1';

/** A text reduced to its lines: start offset, length (with "\n" when present), hash, newline flag. */
function analyze(text) {
  const starts = [];
  const lens = [];
  const hash = [];
  const nl = [];
  let pos = 0;
  const total = text.length;
  while (pos < total) {
    const idx = text.indexOf('\n', pos);
    const end = idx === -1 ? total : idx + 1;
    let h = 0x811c9dc5;
    for (let i = pos; i < end; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    starts.push(pos);
    lens.push(end - pos);
    hash.push(h);
    nl.push(idx === -1 ? 0 : 1);
    pos = end;
  }
  return {
    text,
    starts: Int32Array.from(starts),
    lens: Int32Array.from(lens),
    hash: Int32Array.from(hash),
    nl: Uint8Array.from(nl),
    count: starts.length,
  };
}

/** Two lines equal, by the same code units, newline or its absence included. */
function lineEqual(a, i, b, j) {
  if (a.lens[i] !== b.lens[j] || a.hash[i] !== b.hash[j]) return false;
  return a.text.slice(a.starts[i], a.starts[i] + a.lens[i]) ===
    b.text.slice(b.starts[j], b.starts[j] + b.lens[j]);
}

/**
 * The edit script of the middle region: a lines [aOff, aOff + n) into b lines
 * [bOff, bOff + m), as merged [kind, count] runs in order. Myers's greedy
 * search over typed V snapshots, backtracked exactly.
 */

// One scratch buffer for the Myers V snapshots, shared across cases: every
// cell read during a case was written during that same case, so no result is
// ever carried from one case to the next; sharing only saves re-allocating
// (and re-faulting) tens of megabytes per case.
let sharedV = null;
let sharedCapD = 0;
function myers(a, b, aOff, bOff, n, m) {
  if (n === 0 && m === 0) return [];
  const ha = a.hash.subarray(aOff, aOff + n);
  const hb = b.hash.subarray(bOff, bOff + m);
  const la = a.lens.subarray(aOff, aOff + n);
  const lb = b.lens.subarray(bOff, bOff + m);
  const aStarts = a.starts;
  const bStarts = b.starts;
  const aText = a.text;
  const bText = b.text;
  // Exact check, run only when both hashes and both lengths already agree.
  const verify = (x, y) => aText.slice(aStarts[aOff + x], aStarts[aOff + x] + la[x]) ===
    bText.slice(bStarts[bOff + y], bStarts[bOff + y] + lb[y]);

  // V snapshots: row d starts at d*d, holds 2d+1 entries for k = -d..d step 2;
  // a value is the furthest x reached on that diagonal, -1 when the diagonal
  // has no path at that depth. The shared buffer grows by doubling as d grows.
  let capD = sharedCapD;
  let V = sharedV;
  const ensure = (d) => {
    if (V !== null && d <= capD) return;
    let nc = capD > 0 ? capD : 512;
    while (d > nc) nc *= 2;
    const next = new Int32Array((nc + 1) * (nc + 1));
    if (V !== null) next.set(V.subarray(0, (capD + 1) * (capD + 1)));
    V = next;
    capD = nc;
    sharedV = V;
    sharedCapD = capD;
  };
  ensure(0);

  // Depth 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < n && y < m && ha[x] === hb[y] && la[x] === lb[y] && verify(x, y)) { x++; y++; }
  V[0] = x;
  if (x >= n && y >= m) return [[KEEP, x]];

  let finalD = -1;
  let finalK = 0;
  for (let d = 1; d <= n + m; d++) {
    ensure(d);
    const basePrev = (d - 1) * (d - 1);
    const baseCur = d * d;
    // k = -d: insertion only, from V[d-1][-d+1].
    {
      const k = -d;
      const xUp = V[basePrev];
      const canAdd = xUp !== -1 && xUp - k - 1 < m;
      if (!canAdd) {
        V[baseCur] = -1;
      } else {
        let xc = xUp;
        let yc = xc - k;
        while (xc < n && yc < m && ha[xc] === hb[yc] && la[xc] === lb[yc] && verify(xc, yc)) { xc++; yc++; }
        V[baseCur] = xc;
        if (xc >= n && yc >= m) { finalD = d; finalK = k; }
      }
    }
    if (finalD === -1) {
      // Interior diagonals: one V row index walks both candidates,
      // V[d-1][k+1] at iDown + 2 and V[d][k] at iDown + 2d + 1.
      let iDown = basePrev; // V[d-1][k-1]
      for (let k = -d + 2; k <= d - 2; k += 2) {
        const xDown = V[iDown];
        const xUp = V[iDown + 2];
        const canRemove = xDown !== -1 && xDown < n;
        const canAdd = xUp !== -1 && xUp - k - 1 < m;
        if (!canRemove && !canAdd) {
          V[iDown + 2 * d + 1] = -1;
        } else {
          const delOld = canRemove ? xDown : -2;
          const insOld = canAdd ? xUp - 1 : -2;
          // The deletion when both reach the same point.
          let xc = delOld >= insOld ? xDown + 1 : xUp;
          let yc = xc - k;
          while (xc < n && yc < m && ha[xc] === hb[yc] && la[xc] === lb[yc] && verify(xc, yc)) { xc++; yc++; }
          V[iDown + 2 * d + 1] = xc;
          if (xc >= n && yc >= m) { finalD = d; finalK = k; break; }
        }
        iDown += 2;
      }
    }
    if (finalD === -1) {
      // k = d: deletion only, from V[d-1][d-1].
      const k = d;
      const xDown = V[basePrev + 2 * d - 2];
      const canRemove = xDown !== -1 && xDown < n;
      if (!canRemove) {
        V[baseCur + 2 * d] = -1;
      } else {
        let xc = xDown + 1;
        let yc = xc - k;
        while (xc < n && yc < m && ha[xc] === hb[yc] && la[xc] === lb[yc] && verify(xc, yc)) { xc++; yc++; }
        V[baseCur + 2 * d] = xc;
        if (xc >= n && yc >= m) { finalD = d; finalK = k; }
      }
    }
    if (finalD !== -1) break;
  }
  if (finalD === -1) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack: replay the same choice at each depth, from the snapshots.
  const segs = []; // [kind, count], in reverse order
  x = V[finalD * finalD + finalK + finalD];
  y = x - finalK;
  let dd = finalD;
  let kk = finalK;
  while (dd > 0) {
    const basePrev = (dd - 1) * (dd - 1);
    const xDown = kk === -dd ? -1 : V[basePrev + kk + dd - 2];
    const xUp = kk === dd ? -1 : V[basePrev + kk + dd];
    const canRemove = xDown !== -1 && xDown < n;
    const canAdd = xUp !== -1 && xUp - kk - 1 < m;
    const delOld = canRemove ? xDown : -2;
    const insOld = canAdd ? xUp - 1 : -2;
    let xs;
    let isDel;
    if (delOld >= insOld) { xs = xDown + 1; isDel = true; } else { xs = xUp; isDel = false; }
    const ys = xs - kk;
    if (x > xs) segs.push([KEEP, x - xs]);
    if (isDel) {
      segs.push([DELETE, 1]);
      x = xs - 1;
      y = ys;
      kk = kk - 1;
    } else {
      segs.push([INSERT, 1]);
      x = xs;
      y = ys - 1;
      kk = kk + 1;
    }
    dd--;
  }
  if (x > 0) segs.push([KEEP, x]);

  // Reverse, merging runs of one kind.
  const runs = [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    const last = runs.length ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last[0] === s[0]) last[1] += s[1];
    else runs.push([s[0], s[1]]);
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" when it had none. */
function written(op, t, i) {
  const line = t.text.slice(t.starts[i], t.starts[i] + t.lens[i]);
  return t.nl[i] ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = analyze(input.old);
  const b = analyze(input.new);
  const n = a.count;
  const m = b.count;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && lineEqual(a, prefix, b, prefix)) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && lineEqual(a, n - 1 - suffix, b, m - 1 - suffix)) suffix++;
  const mid = myers(a, b, prefix, prefix, n - prefix - suffix, m - prefix - suffix);
  const runs = [];
  const pushRun = (kind, count) => {
    const last = runs.length ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  if (prefix > 0) pushRun(KEEP, prefix);
  for (const r of mid) pushRun(r[0], r[1]);
  if (suffix > 0) pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    const kind = r[0];
    const count = r[1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length ? changes[changes.length - 1] : undefined;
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
    const h = hunks.length ? hunks[hunks.length - 1] : undefined;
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
      for (; at < c.o; at++) out.push(written('=', a, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a, at));
  }
  return out.join('');
}
