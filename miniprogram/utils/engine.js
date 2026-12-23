'use strict';

/*
 * 2048 · 数字合成 —— 纯逻辑引擎（不依赖 wx API）
 * 棋盘用 4×4 的二维数组表示：格子为方块对象 { id, value, r, c } 或 null。
 * computeMove 不修改传入的方块与棋盘，而是返回一份“移动计划”，
 * 页面层据此更新位置并播放滑动 / 合并动画。
 */
const SIZE = 4;
const WIN_VALUE = 2048;
const MAX_HISTORY = 30;

function createEmptyGrid() {
  const grid = [];
  for (let r = 0; r < SIZE; r++) {
    const row = [];
    for (let c = 0; c < SIZE; c++) row.push(null);
    grid.push(row);
  }
  return grid;
}

function gridValues(grid) {
  return grid.map(function (row) {
    return row.map(function (t) { return t ? t.value : 0; });
  });
}

function maxTileValue(grid) {
  let max = 0;
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const t = grid[r][c];
      if (t && t.value > max) max = t.value;
    }
  }
  return max;
}

/*
 * 计算一次滑动（不修改传入的棋盘）
 * 每行 / 每列按“从目标边向里”的顺序取出方块；
 * 相邻且相等、且本轮尚未合并过的两个方块合成一个（每个方块每回合只合并一次，不连锁）。
 * 返回：
 *   moved        是否有任何方块移动或合并
 *   gained       本次合并获得的分数
 *   reached2048  本次是否合出了 2048
 *   entries      存活方块：{ tile, value, r, c, didMerge }
 *   ghosts       被合并掉的方块：{ tile, value, r, c }（r/c 为合并目标格，用于滑入动画）
 */
function computeMove(grid, dir) {
  const dr = dir === 'down' ? 1 : dir === 'up' ? -1 : 0;
  const dc = dir === 'right' ? 1 : dir === 'left' ? -1 : 0;
  const entries = [];
  if (!dr && !dc) return { moved: false, gained: 0, reached2048: false, entries: entries, ghosts: [] };

  const pendingGhosts = [];
  let gained = 0;
  let moved = false;
  let reached2048 = false;

  for (let line = 0; line < SIZE; line++) {
    const lineEntries = [];
    for (let i = 0; i < SIZE; i++) {
      let r, c;
      if (dc !== 0) { r = line; c = dc < 0 ? i : SIZE - 1 - i; }
      else { c = line; r = dr < 0 ? i : SIZE - 1 - i; }
      const t = grid[r][c];
      if (!t) continue;
      const last = lineEntries[lineEntries.length - 1];
      if (last && !last.mergedThisMove && last.value === t.value) {
        last.value *= 2;
        last.mergedThisMove = true;
        last.didMerge = true;
        gained += last.value;
        if (last.value === WIN_VALUE) reached2048 = true;
        pendingGhosts.push({ tile: t, entry: last });
      } else {
        lineEntries.push({ tile: t, value: t.value, mergedThisMove: false, didMerge: false, r: 0, c: 0 });
      }
    }
    lineEntries.forEach(function (e, idx) {
      if (dc !== 0) { e.r = line; e.c = dc < 0 ? idx : SIZE - 1 - idx; }
      else { e.c = line; e.r = dr < 0 ? idx : SIZE - 1 - idx; }
      if (e.tile.r !== e.r || e.tile.c !== e.c) moved = true;
      if (e.didMerge) moved = true;
      entries.push(e);
    });
  }

  const ghosts = pendingGhosts.map(function (g) {
    return { tile: g.tile, value: g.tile.value, r: g.entry.r, c: g.entry.c };
  });

  return { moved: moved || gained > 0, gained: gained, reached2048: reached2048, entries: entries, ghosts: ghosts };
}

function hasMoves(grid) {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const t = grid[r][c];
      if (!t) return true;
      if (c + 1 < SIZE && grid[r][c + 1] && grid[r][c + 1].value === t.value) return true;
      if (r + 1 < SIZE && grid[r + 1][c] && grid[r + 1][c].value === t.value) return true;
    }
  }
  return false;
}

function intOr(v, d) {
  const n = Number(v);
  return (isFinite(n) && n >= 0) ? Math.floor(n) : d;
}

/* 校验并清洗 4×4 数值矩阵：只接受 0 或 2 的整数次幂（上限 2^20） */
function sanitizeGrid(raw) {
  if (!Array.isArray(raw) || raw.length !== SIZE) return null;
  const out = [];
  for (let r = 0; r < SIZE; r++) {
    if (!Array.isArray(raw[r]) || raw[r].length !== SIZE) return null;
    const row = [];
    for (let c = 0; c < SIZE; c++) {
      const v = raw[r][c];
      if (v === 0 || v === null || v === undefined) { row.push(0); continue; }
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 2 || v > 1048576 || (v & (v - 1)) !== 0) return null;
      row.push(v);
    }
    out.push(row);
  }
  return out;
}

function sanitizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    if (!s || typeof s !== 'object') continue;
    const g = sanitizeGrid(s.grid);
    if (!g) continue;
    out.push({ grid: g, score: intOr(s.score, 0), won: !!s.won, winSeen: !!s.winSeen, moves: intOr(s.moves, 0) });
    if (out.length > MAX_HISTORY) out.shift();
  }
  return out;
}

/* 仅供测试 / 校验：对数值矩阵做一次模拟移动 */
function simulate(vals, dir) {
  const g = createEmptyGrid();
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const v = vals[r] && vals[r][c];
      if (v) g[r][c] = { id: 0, value: v, r: r, c: c };
    }
  }
  const plan = computeMove(g, dir);
  const out = createEmptyGrid().map(function (row) { return row.map(function () { return 0; }); });
  plan.entries.forEach(function (e) { out[e.r][e.c] = e.value; });
  return { moved: plan.moved, gained: plan.gained, reached2048: plan.reached2048, grid: out };
}

module.exports = {
  SIZE: SIZE,
  WIN_VALUE: WIN_VALUE,
  MAX_HISTORY: MAX_HISTORY,
  createEmptyGrid: createEmptyGrid,
  gridValues: gridValues,
  maxTileValue: maxTileValue,
  computeMove: computeMove,
  hasMoves: hasMoves,
  intOr: intOr,
  sanitizeGrid: sanitizeGrid,
  sanitizeHistory: sanitizeHistory,
  simulate: simulate
};
