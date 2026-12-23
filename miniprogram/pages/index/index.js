'use strict';

const engine = require('../../utils/engine.js');

const STORE_KEY = 'wx.2048.v1';
const CHIP_VALUES = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];
// 不同位数在格子里的字号比例（格子边长的倍数），与网页版保持一致
const FS = { 1: 0.48, 2: 0.43, 3: 0.35, 4: 0.275, 5: 0.225, 6: 0.19 };
const NUDGE_CLASS = { left: 'nudge-left', right: 'nudge-right', up: 'nudge-up', down: 'nudge-down' };

function fmt(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function tileClass(v) {
  return 'v' + (v <= 4096 ? v : 'super');
}
function axisAndDir(dx, dy) {
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

Page({
  data: {
    boardW: 345, cell: 75, step: 84, tileRadius: 9, boardRadius: 16,
    bgCells: [], tiles: [], chips: [],
    scoreText: '0', bestText: '0', moves: 0, maxTile: '2', routeCount: '进度 1 / 11',
    undoDisabled: true, haptics: true,
    scoreBumpCls: '', bestBumpCls: '', scoreFx: [],
    boardNudge: '',
    animMs: 130,
    overlay: null
  },

  /* ============================================================
     生命周期
     ============================================================ */
  onLoad() {
    this.grid = engine.createEmptyGrid();   // 4×4 方块对象或 null
    this.tiles = new Map();                 // id → 存活方块对象
    this.ghosts = [];                       // 合并时被吃掉的方块（短暂保留做滑入动画）
    this.ghostTimers = [];
    this.fxTimers = [];
    this.nextId = 1;
    this.score = 0;
    this.best = 0;
    this.moves = 0;
    this.won = false;
    this.winSeen = false;
    this.over = false;
    this.history = [];
    this.haptics = true;
    this.overlayMode = null;
    this.overlayData = null;
    this.overlayTimer = null;
    this.overlayKind = null;
    this.touch = null;
    this.nudgeTimer = null;
    this.animMs = 130;
    this.bumpSeq = 0;
    this.fxSeq = 0;
    this.scoreBumpCls = '';
    this.bestBumpCls = '';
    this.scoreFx = [];
    this.boardNudge = '';
    this.bgCells = [];

    this.setupLayout();
    this.setData({ bgCells: this.bgCells });   // 16 个背景格只下发一次，之后每次移动不再重复传
    const loaded = this.loadState();
    if (!loaded) {
      this.newGame(false);
    } else {
      this.render();
      if (this.over) this.showOverlay('over');
      else if (this.won && !this.winSeen) this.showOverlay('win');
    }
  },

  onHide() { this.save(); },

  onUnload() {
    this.save();
    this.cancelPendingOverlay();
    this.clearGhostTimers();
    this.clearFxTimers();
    if (this.nudgeTimer) { clearTimeout(this.nudgeTimer); this.nudgeTimer = null; }
  },

  onShareAppMessage() {
    const mt = engine.maxTileValue(this.grid) || 2;
    const title = this.won
      ? '我在 2048 合出了 ' + fmt(mt) + '，最高分 ' + fmt(this.best) + '，来挑战我！'
      : '2048 · 数字合成：最高分 ' + fmt(this.best) + '，来一局？';
    return { title: title, path: '/pages/index/index' };
  },

  onShareTimeline() {
    return { title: '2048 · 数字合成：最高分 ' + fmt(this.best) + '，来挑战！', query: '' };
  },

  /* ============================================================
     布局：棋盘用像素精确计算（适配不同屏宽与折叠屏），其余用 rpx
     ============================================================ */
  setupLayout() {
    let info = {};
    try {
      info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    } catch (e) {}
    const windowWidth = info.windowWidth || 375;
    const boardW = Math.min(windowWidth - 30, 520);
    const gap = Math.max(8, Math.min(14, Math.round(boardW * 0.026)));
    const cell = (boardW - 5 * gap) / 4;
    const step = cell + gap;
    this.layout = {
      windowWidth: windowWidth,
      boardW: boardW,
      gap: gap,
      cell: cell,
      step: step,
      tileRadius: Math.max(8, Math.min(16, Math.round(cell * 0.125))),
      boardRadius: Math.max(18, Math.min(26, Math.round(boardW * 0.046)))
    };
    const bg = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        bg.push({
          id: r * 4 + c,
          x: +(gap + c * step).toFixed(2),
          y: +(gap + r * step).toFixed(2)
        });
      }
    }
    this.bgCells = bg;
  },

  /* ============================================================
     棋盘数据的建立 / 读取 / 存档
     ============================================================ */
  applyGridValues(vals) {
    this.clearGhostTimers();
    this.ghosts = [];
    this.grid = engine.createEmptyGrid();
    this.tiles = new Map();
    this.nextId = 1;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const v = vals[r][c];
        if (v > 0) {
          const t = { id: this.nextId++, value: v, r: r, c: c, anim: '' };
          this.grid[r][c] = t;
          this.tiles.set(t.id, t);
        }
      }
    }
  },

  spawnTile() {
    const empties = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (!this.grid[r][c]) empties.push([r, c]);
      }
    }
    if (!empties.length) return null;
    const pick = empties[Math.floor(Math.random() * empties.length)];
    const value = Math.random() < 0.9 ? 2 : 4;   // 经典概率：90% 出 2，10% 出 4
    const t = { id: this.nextId++, value: value, r: pick[0], c: pick[1], anim: '' };
    this.grid[t.r][t.c] = t;
    this.tiles.set(t.id, t);
    t.anim = 'spawn';   // 新方块：由 WXSS 的 spawnIn 动画从 0.32 倍弹出
    return t;
  },

  snapshot() {
    return { grid: engine.gridValues(this.grid), score: this.score, won: this.won, winSeen: this.winSeen, moves: this.moves };
  },

  save() {
    try {
      wx.setStorageSync(STORE_KEY, JSON.stringify({
        v: 1,
        grid: engine.gridValues(this.grid),
        score: this.score,
        best: this.best,
        won: this.won,
        winSeen: this.winSeen,
        over: this.over,
        moves: this.moves,
        haptics: this.haptics,
        history: this.history.slice(-engine.MAX_HISTORY)
      }));
    } catch (e) { /* 存储不可用时继续玩，只是不记进度 */ }
  },

  loadState() {
    let d = null;
    try {
      d = JSON.parse(wx.getStorageSync(STORE_KEY) || 'null');
    } catch (e) { return false; }
    if (!d || d.v !== 1) return false;
    const g = engine.sanitizeGrid(d.grid);
    if (!g) return false;
    this.best = engine.intOr(d.best, 0);
    this.haptics = d.haptics !== false;
    const hasAny = g.some(function (row) { return row.some(function (v) { return v > 0; }); });
    if (!hasAny) return false;
    this.score = engine.intOr(d.score, 0);
    this.moves = engine.intOr(d.moves, 0);
    if (this.best < this.score) this.best = this.score;
    this.won = !!d.won;
    this.winSeen = !!d.winSeen;
    this.history = engine.sanitizeHistory(d.history);
    this.applyGridValues(g);
    this.over = !engine.hasMoves(this.grid);
    return true;
  },

  /* ============================================================
     渲染：把逻辑状态整理成 WXML 所需的数据
     ============================================================ */
  render() {
    const L = this.layout;
    const tiles = [];
    const self = this;

    this.tiles.forEach(function (t) {
      const digits = Math.min(6, String(t.value).length);
      tiles.push({
        id: t.id,
        value: String(t.value),
        x: +(L.gap + t.c * L.step).toFixed(2),
        y: +(L.gap + t.r * L.step).toFixed(2),
        fs: Math.round(L.cell * (FS[digits] || 0.19)),
        vCls: tileClass(t.value),
        animCls: t.anim || '',
        zCls: (t.anim && t.anim.indexOf('pop') === 0) ? 'tile-top' : ''
      });
    });
    this.ghosts.forEach(function (g) {
      const digits = Math.min(6, String(g.value).length);
      tiles.push({
        id: g.id,
        value: String(g.value),
        x: +(L.gap + g.c * L.step).toFixed(2),
        y: +(L.gap + g.r * L.step).toFixed(2),
        fs: Math.round(L.cell * (FS[digits] || 0.19)),
        vCls: tileClass(g.value),
        animCls: '',
        zCls: 'tile-ghost'
      });
    });

    const mt = engine.maxTileValue(this.grid);
    // 合成路线只在最高方块变化时重算并下发；平时沿用缓存，减少每次移动的 setData 体积
    const data = {
      boardW: L.boardW,
      cell: L.cell,
      step: L.step,
      tileRadius: L.tileRadius,
      boardRadius: L.boardRadius,
      tiles: tiles,
      scoreText: fmt(this.score),
      bestText: fmt(this.best),
      moves: this.moves,
      maxTile: fmt(mt),
      undoDisabled: this.history.length === 0,
      haptics: this.haptics,
      scoreBumpCls: this.scoreBumpCls,
      bestBumpCls: this.bestBumpCls,
      scoreFx: this.scoreFx,
      boardNudge: this.boardNudge,
      animMs: this.animMs,
      overlay: this.overlayData
    };
    if (this._chipsMax !== mt) {
      this._chipsMax = mt;
      const cur = Math.min(mt, engine.WIN_VALUE);
      let lit = 0;
      this._chipsCache = CHIP_VALUES.map(function (v) {
        const reached = mt >= v;
        if (reached) lit++;
        return {
          v: String(v),
          vCls: 'v' + v,
          stateCls: (reached ? '' : 'off ') + (reached && v === cur ? 'current' : '')
        };
      });
      this._routeCount = mt >= engine.WIN_VALUE ? '已合出 2048' : ('进度 ' + lit + ' / ' + CHIP_VALUES.length);
      data.chips = this._chipsCache;
    }
    data.routeCount = this._routeCount;
    self.setData(data);
  },

  /* ============================================================
     动画 / 计分飘字辅助
     ============================================================ */
  addScoreFx(gained) {
    // 只更新内存列表并安排清理；紧接着的 render() 会随本次移动一起下发 scoreFx
    const self = this;
    const id = ++this.fxSeq;
    this.scoreFx.push({ id: id, text: fmt(gained) });
    const timer = setTimeout(function () {
      self.scoreFx = self.scoreFx.filter(function (x) { return x.id !== id; });
      self.setData({ scoreFx: self.scoreFx });
    }, 900);
    this.fxTimers.push(timer);
  },

  buzz() {
    if (!this.haptics) return;
    try { if (wx.vibrateShort) wx.vibrateShort({ type: 'light' }); } catch (e) {}
  },

  clearGhostTimers() {
    this.ghostTimers.forEach(clearTimeout);
    this.ghostTimers = [];
  },

  clearFxTimers() {
    this.fxTimers.forEach(clearTimeout);
    this.fxTimers = [];
  },

  /* ============================================================
     核心：走一步
     ============================================================ */
  applyMove(dir) {
    if (this.overlayMode || this.over) return false;
    const plan = engine.computeMove(this.grid, dir);
    if (!plan.moved) {
      // 推不动：棋盘朝该方向轻轻回弹一下，不计步
      this.boardNudge = NUDGE_CLASS[dir] || '';
      this.setData({ boardNudge: this.boardNudge });
      if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
      const self = this;
      this.nudgeTimer = setTimeout(function () {
        self.nudgeTimer = null;
        self.boardNudge = '';
        self.setData({ boardNudge: '' });
      }, 220);
      return false;
    }

    this.cancelPendingOverlay();
    // 先把“移动前”存进撤销栈，再改棋盘
    this.history.push(this.snapshot());
    if (this.history.length > engine.MAX_HISTORY) this.history.shift();

    // 上一步可能还有没消失的合并残影，直接清掉，避免快速连滑时堆积
    this.clearGhostTimers();
    this.ghosts = [];

    const next = engine.createEmptyGrid();
    let mergedCount = 0;
    plan.entries.forEach((e) => {
      const t = e.tile;
      if (t.value !== e.value) {
        t.value = e.value;
        // 每个方块自己的 pop-a / pop-b 交替：连续合并时类名必然变化，动画每次都能重播
        t.popSeq = (t.popSeq || 0) + 1;
        t.anim = t.popSeq % 2 ? 'pop-a' : 'pop-b';
        mergedCount += 1;
      }
      t.r = e.r;
      t.c = e.c;
      next[e.r][e.c] = t;
    });

    // 被合并的方块滑到目标格，垫在下面；200ms 后从数据里移除
    const self = this;
    plan.ghosts.forEach((g) => {
      this.tiles.delete(g.tile.id);       // 从存活集合移除，只保留在残影列表里
      const ghost = { id: g.tile.id, value: g.tile.value, r: g.r, c: g.c };
      this.ghosts.push(ghost);
      const timer = setTimeout(function () {
        self.ghosts = self.ghosts.filter(function (x) { return x.id !== ghost.id; });
        self.render();
      }, 200);
      this.ghostTimers.push(timer);
    });

    this.grid = next;
    this.score += plan.gained;
    this.moves += 1;
    let newBest = false;
    if (this.score > this.best) { this.best = this.score; newBest = true; }
    const justWon = plan.reached2048 && !this.won;
    if (justWon) { this.won = true; this.winSeen = false; }

    this.spawnTile();
    this.over = !engine.hasMoves(this.grid);

    if (plan.gained > 0) {
      this.bumpSeq += 1;
      this.scoreBumpCls = 'bump-' + (this.bumpSeq % 2 ? 'a' : 'b');
      this.addScoreFx(plan.gained);
    }
    if (newBest) {
      this.bumpSeq += 1;
      this.bestBumpCls = 'bump-' + (this.bumpSeq % 2 ? 'a' : 'b');
    }
    if (mergedCount > 0) this.buzz();

    this.save();
    this.render();

    if (this.over) this.scheduleOverlay('over');
    else if (this.won && !this.winSeen) this.scheduleOverlay('win');
    return true;
  },

  /* ============================================================
     撤销 / 新开局 / 震动开关
     ============================================================ */
  undo() {
    if (this.overlayMode === 'confirm') return false;
    if (!this.history.length) return false;
    this.cancelPendingOverlay();
    this.overlayMode = null;
    this.overlayData = null;
    if (this.nudgeTimer) { clearTimeout(this.nudgeTimer); this.nudgeTimer = null; }
    this.boardNudge = '';
    this.clearFxTimers();
    this.scoreFx = [];
    this.scoreBumpCls = '';
    this.bestBumpCls = '';

    const snap = this.history.pop();
    this.applyGridValues(snap.grid);
    this.score = snap.score;
    this.won = !!snap.won;
    this.winSeen = !!snap.winSeen;
    this.moves = snap.moves;
    this.over = !engine.hasMoves(this.grid);
    this.save();
    this.render();
    return true;
  },

  newGame() {
    this.cancelPendingOverlay();
    this.overlayMode = null;
    this.overlayData = null;
    this.clearGhostTimers();
    this.ghosts = [];
    this.clearFxTimers();
    this.scoreFx = [];
    if (this.nudgeTimer) { clearTimeout(this.nudgeTimer); this.nudgeTimer = null; }
    this.boardNudge = '';
    this.scoreBumpCls = '';
    this.bestBumpCls = '';
    this.grid = engine.createEmptyGrid();
    this.tiles = new Map();
    this.nextId = 1;
    this.score = 0;
    this.moves = 0;
    this.won = false;
    this.winSeen = false;
    this.over = false;
    this.history = [];
    this.spawnTile();
    this.spawnTile();
    this.save();
    this.render();
  },

  onNewTap() {
    if (this.overlayMode) return;
    if (this.over) { this.showOverlay('over'); return; }
    if (this.moves === 0) { this.newGame(); return; }
    this.showOverlay('confirm');
  },

  onUndoTap() {
    this.undo();
  },

  onToggleHaptics() {
    this.haptics = !this.haptics;
    this.save();
    this.setData({ haptics: this.haptics });
    if (this.haptics) this.buzz();
  },

  /* ============================================================
     弹层：过关 / 终局 / 重开确认
     ============================================================ */
  cancelPendingOverlay() {
    if (this.overlayTimer) { clearTimeout(this.overlayTimer); this.overlayTimer = null; }
    this.overlayKind = null;
  },

  scheduleOverlay(kind) {
    this.cancelPendingOverlay();
    this.overlayKind = kind;
    const self = this;
    this.overlayTimer = setTimeout(function () {
      const k = self.overlayKind;
      self.overlayTimer = null;
      self.overlayKind = null;
      if (self.overlayMode) return;
      if (k === 'over' && self.over) self.showOverlay('over');
      else if (k === 'win' && !self.over && self.won && !self.winSeen) self.showOverlay('win');
    }, kind === 'over' ? 480 : 420);
  },

  showOverlay(mode) {
    this.cancelPendingOverlay();
    if (this.nudgeTimer) { clearTimeout(this.nudgeTimer); this.nudgeTimer = null; }
    this.boardNudge = '';
    this.overlayMode = mode;
    const ov = { mode: mode, badge: '2048', badgeCls: 'v2048', title: '', descLines: [], stats: [], actions: [], showShare: true };

    if (mode === 'win') {
      ov.title = '2048 达成！';
      ov.descLines = ['从 2 到 2048，这一步很漂亮。', '要继续合下去吗？'];
      ov.stats = [{ label: '本局得分', value: fmt(this.score) }, { label: '步数', value: fmt(this.moves) }];
      ov.actions = [
        { key: 'continue', label: '继续挑战', cls: 'btn-primary', action: 'continue' },
        { key: 'new', label: '再来一局', cls: 'btn-ghost', action: 'new' }
      ];
    } else if (mode === 'over') {
      const mt = engine.maxTileValue(this.grid) || 2;
      const perfect = this.won && !this.winSeen;
      ov.badge = String(mt);
      ov.badgeCls = tileClass(mt);
      if (perfect) {
        ov.title = '2048 达成 · 完美收官';
        ov.descLines = ['棋盘刚好走到尽头，', '这一局漂亮地收尾了。'];
        this.winSeen = true;   // 用胜利版结算后不再重复弹过关层
      } else {
        ov.title = '没有可走的步了';
        ov.descLines = this.won
          ? ['已经合出了 2048，', '再开一局，冲更高的分数吧。']
          : ['就差一点点了。', '换个方向，再试一次？'];
      }
      ov.stats = [{ label: '本局得分', value: fmt(this.score) }, { label: '最高分', value: fmt(this.best) }];
      ov.actions = this.history.length
        ? [
            { key: 'undo', label: '撤销一步', cls: 'btn-primary', action: 'undo' },
            { key: 'new', label: '再来一局', cls: 'btn-ghost', action: 'new' }
          ]
        : [{ key: 'new', label: '再来一局', cls: 'btn-primary', action: 'new' }];
    } else {
      ov.mode = 'confirm';
      ov.badge = '?';
      ov.badgeCls = 'plain';
      ov.title = '重新开始？';
      ov.descLines = ['当前这一局（得分 ' + fmt(this.score) + '）', '将被清空，最高分记录会保留。'];
      ov.actions = [
        { key: 'cancel', label: '继续这局', cls: 'btn-primary', action: 'cancel' },
        { key: 'new', label: '重新开始', cls: 'btn-ghost', action: 'new' }
      ];
      ov.showShare = false;
    }

    this.overlayData = ov;
    this.save();
    this.setData({ overlay: ov, boardNudge: '' });
  },

  dismissOverlay() {
    const mode = this.overlayMode;
    if (!mode) return;
    this.overlayMode = null;
    this.overlayData = null;
    if (mode === 'win') this.winSeen = true;
    this.save();
    this.setData({ overlay: null });
  },

  onOverlayTap(e) {
    const act = e.currentTarget.dataset.action;
    if (act === 'continue' || act === 'cancel') {
      this.dismissOverlay();
    } else if (act === 'new') {
      this.newGame();
    } else if (act === 'undo') {
      this.undo();
    }
  },

  noop() {},

  /* ============================================================
     触屏：一次滑动走一步，22px 阈值防误触
     ============================================================ */
  onTouchStart(e) {
    if (this.overlayMode || this.over) { this.touch = null; return; }
    const t = e.touches && e.touches[0];
    if (!t) { this.touch = null; return; }
    this.touch = { x: t.clientX, y: t.clientY, axis: null, fired: false };
  },

  onTouchMove(e) {
    if (!this.touch || this.touch.fired) return;
    const t = e.touches && e.touches[0];
    if (!t) return;
    const dx = t.clientX - this.touch.x;
    const dy = t.clientY - this.touch.y;
    if (!this.touch.axis) {
      if (dx * dx + dy * dy < 100) return;   // 先走 10px 判断主轴，避免斜向抖动
      this.touch.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    }
    const TH = 22;                            // 主轴走满 22px 触发一次移动
    if (this.touch.axis === 'x' && Math.abs(dx) >= TH) {
      this.touch.fired = true;
      this.applyMove(axisAndDir(dx, dy));
    } else if (this.touch.axis === 'y' && Math.abs(dy) >= TH) {
      this.touch.fired = true;
      this.applyMove(axisAndDir(dx, dy));
    }
  },

  onTouchEnd() {
    this.touch = null;
  }
});
