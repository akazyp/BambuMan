import type { Look } from '../look';
import {
  CAM_Z,
  FLOATS,
  SpoolRenderer,
  VIEW_H,
  packLook,
  writeInstance,
  type PackedLook,
} from './spoolRenderer';

export type SceneMode = 'flow' | 'wall';

export interface SceneRoll {
  id: string;
  fill: number;
  refill: boolean;
}

export interface SceneSpec {
  id: string;
  look: Look;
  /** 0-1，按目标色找耗材时压暗不接近的 */
  dim: number;
  rolls: SceneRoll[];
}

export interface SceneInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SceneCallbacks {
  /** byUser 为 false 表示焦点因料卷增减而被动改变 */
  onFocus: (specId: string | null, byUser: boolean) => void;
  onOpen: (specId: string) => void;
}

// 每个实例的弹簧通道
const X = 0;
const Y = 1;
const Z = 2;
const S = 3;
const YAW = 4;
const PITCH = 5;
const FILL = 6;
const DIM = 7;
const SPIN = 8;
const CH = 9;

const FLOOR = -0.88;
const MAX_STACK = 6;
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');

interface Body {
  rollId: string;
  spec: SceneSpec;
  index: number;
  stack: number;
  cur: Float32Array;
  vel: Float32Array;
  to: Float32Array;
  delay: number;
  dying: boolean;
  refill: boolean;
  look: PackedLook;
}

interface Slot {
  x: number;
  y: number;
  s: number;
}

/** 色墙每个料卷下方留给文字的高度（px） */
const LABEL_H = 84;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** 色卡墙的场景：布局、弹簧、指针交互。所有内容静止后停止渲染循环。 */
export class SpoolScene {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: SpoolRenderer;
  private readonly ro: ResizeObserver;
  private readonly offs: Array<() => void> = [];

  private specs: SceneSpec[] = [];
  private bodies: Body[] = [];
  private byRoll = new Map<string, Body>();
  private data = new Float32Array(0);

  private mode: SceneMode = 'flow';
  private insets: SceneInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  private w = 1;
  private h = 1;

  private focus = 0;
  private focusV = 0;
  private focusTo = 0;
  private focusId: string | null = null;
  private scroll = 0;
  private scrollTo = 0;
  private scrollMax = 0;
  private slots: Slot[] = [];
  private slotsDirty = true;
  private stackShift = 0;

  private ptr = { x: 0, y: 0, inside: false };
  private tilt = { x: 0, y: 0 };
  private hover = -1;
  private drag: {
    x: number;
    y: number;
    from: number;
    moved: boolean;
    lastX: number;
    lastT: number;
    v: number;
  } | null = null;
  private snapTimer: number | undefined;

  private raf = 0;
  private last = 0;
  private readonly ambient = [0.3, 0.3, 0.33];
  private labels = new Map<string, HTMLElement>();
  private labelW = 160;
  private selectedId: string | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly cb: SceneCallbacks,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    this.renderer = new SpoolRenderer(this.canvas);
    host.appendChild(this.canvas);

    this.ro = new ResizeObserver(() => {
      this.w = Math.max(1, host.clientWidth);
      this.h = Math.max(1, host.clientHeight);
      this.renderer.resize(this.w, this.h);
      this.slotsDirty = true;
      this.kick();
    });
    this.ro.observe(host);
    this.w = Math.max(1, host.clientWidth);
    this.h = Math.max(1, host.clientHeight);
    this.renderer.resize(this.w, this.h);

    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      host.addEventListener(type, fn, opts);
      this.offs.push(() => host.removeEventListener(type, fn, opts));
    };
    on('pointermove', this.onMove);
    on('pointerdown', this.onDown);
    on('pointerup', this.onUp);
    on('pointercancel', () => (this.drag = null));
    on('pointerleave', () => {
      this.ptr.inside = false;
      this.setHover(-1);
      this.kick();
    });
    on('wheel', this.onWheel, { passive: false });

    const lost = (e: Event) => e.preventDefault();
    const restored = () => {
      this.renderer.init();
      this.kick();
    };
    this.canvas.addEventListener('webglcontextlost', lost);
    this.canvas.addEventListener('webglcontextrestored', restored);
    this.offs.push(() => {
      this.canvas.removeEventListener('webglcontextlost', lost);
      this.canvas.removeEventListener('webglcontextrestored', restored);
    });
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.snapTimer);
    this.ro.disconnect();
    this.offs.forEach((f) => f());
    this.renderer.dispose();
    this.canvas.remove();
  }

  // ---------- 外部接口 ----------

  setSpecs(specs: SceneSpec[], preferFocus?: string | null): void {
    this.specs = specs;
    const alive = new Set<string>();
    const first = this.bodies.length === 0;

    specs.forEach((spec, index) => {
      spec.rolls.slice(0, MAX_STACK).forEach((roll, stack) => {
        alive.add(roll.id);
        let b = this.byRoll.get(roll.id);
        if (!b) {
          b = {
            rollId: roll.id,
            spec,
            index,
            stack,
            cur: new Float32Array(CH),
            vel: new Float32Array(CH),
            to: new Float32Array(CH),
            delay: first ? (0.45 * index) / specs.length + 0.05 * stack : 0,
            dying: false,
            refill: roll.refill,
            look: packLook(spec.look),
          };
          // 新料卷从上方旋转落入
          b.cur.set([
            (index - specs.length / 2) * 0.35,
            first ? -1 : 4.4,
            first ? -9 : 1,
            0.01,
            1.5,
            0,
            0,
            1,
            -5,
          ]);
          this.byRoll.set(roll.id, b);
          this.bodies.push(b);
        }
        b.spec = spec;
        b.index = index;
        b.stack = stack;
        b.dying = false;
        b.refill = roll.refill;
        b.to[FILL] = roll.fill;
        b.look = packLook(spec.look);
      });
    });
    for (const b of this.bodies) if (!alive.has(b.rollId)) b.dying = true;

    const keep = preferFocus ?? this.focusId;
    const at = specs.findIndex((s) => s.id === keep);
    if (at >= 0) {
      this.focusTo = at;
      if (first) this.focus = at;
    } else {
      if (first) this.focusTo = Math.floor(specs.length / 2);
      this.focusTo = clamp(Math.round(this.focusTo), 0, Math.max(0, specs.length - 1));
      if (first) this.focus = this.focusTo;
    }
    this.hover = -1;
    this.slotsDirty = true;
    this.emitFocus(true, false);
    this.kick();
  }

  setMode(mode: SceneMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.slotsDirty = true;
    this.scroll = this.scrollTo = 0;
    this.setHover(-1);
    for (const b of this.bodies) b.delay = (0.22 * b.index) / Math.max(1, this.specs.length);
    this.kick();
  }

  setInsets(insets: SceneInsets): void {
    this.insets = insets;
    this.slotsDirty = true;
    this.kick();
  }

  setLabels(labels: Map<string, HTMLElement>): void {
    this.labels = labels;
    this.kick();
  }

  /** 用位置和明暗区分当前编辑的料卷，避免背景色干扰比色。 */
  setSelected(id: string | null): void {
    this.selectedId = id;
    this.slotsDirty = true;
    this.kick();
  }

  focusSpec(id: string, byUser = true): void {
    const i = this.specs.findIndex((s) => s.id === id);
    if (i < 0) return;
    this.focusTo = i;
    this.emitFocus(false, byUser);
    this.kick();
  }

  step(delta: number): void {
    this.focusTo = clamp(Math.round(this.focusTo) + delta, 0, this.specs.length - 1);
    this.emitFocus();
    this.kick();
  }

  // ---------- 指针 ----------

  private locate(e: MouseEvent): void {
    const r = this.host.getBoundingClientRect();
    this.ptr.x = ((e.clientX - r.left) / this.w) * 2 - 1;
    this.ptr.y = 1 - ((e.clientY - r.top) / this.h) * 2;
    this.ptr.inside = true;
  }

  private onMove = (e: PointerEvent): void => {
    this.locate(e);
    const d = this.drag;
    if (d) {
      const dx = e.clientX - d.x;
      if (!d.moved && Math.abs(dx) > 5) {
        d.moved = true;
        this.host.setPointerCapture(e.pointerId);
      }
      if (d.moved && this.mode === 'flow') {
        this.focusTo = clamp(d.from - dx / 130, -0.4, this.specs.length - 0.6);
        const now = performance.now();
        d.v = ((e.clientX - d.lastX) / Math.max(1, now - d.lastT)) * 0.6 + d.v * 0.4;
        d.lastX = e.clientX;
        d.lastT = now;
        this.emitFocus();
      }
    } else {
      this.setHover(this.pick());
    }
    this.kick();
  };

  private onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.locate(e);
    window.clearTimeout(this.snapTimer);
    this.drag = {
      x: e.clientX,
      y: e.clientY,
      from: this.focusTo,
      moved: false,
      lastX: e.clientX,
      lastT: performance.now(),
      v: 0,
    };
  };

  private onUp = (e: PointerEvent): void => {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    this.locate(e);
    if (d.moved) {
      if (this.mode === 'flow') {
        const fresh = performance.now() - d.lastT < 60 ? d.v : 0;
        this.focusTo = clamp(Math.round(this.focusTo - fresh * 2.2), 0, this.specs.length - 1);
        this.emitFocus();
      }
    } else {
      const i = this.pick();
      if (i >= 0) {
        const spec = this.specs[i];
        if (this.mode === 'flow' && i !== Math.round(this.focusTo)) this.focusSpec(spec.id);
        else {
          this.focusTo = i;
          this.emitFocus();
          this.cb.onOpen(spec.id);
        }
      }
    }
    this.kick();
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (this.mode === 'wall') {
      this.scrollTo = clamp(this.scrollTo + (e.deltaY / this.h) * VIEW_H, 0, this.scrollMax);
    } else if (this.mode === 'flow') {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.focusTo = clamp(this.focusTo + clamp(delta, -90, 90) * 0.009, -0.3, this.specs.length - 0.7);
      this.emitFocus();
      window.clearTimeout(this.snapTimer);
      this.snapTimer = window.setTimeout(() => {
        this.focusTo = clamp(Math.round(this.focusTo), 0, Math.max(0, this.specs.length - 1));
        this.emitFocus();
        this.kick();
      }, 130);
    }
    this.kick();
  };

  private setHover(i: number): void {
    if (i === this.hover) return;
    this.hover = i;
    this.host.style.cursor = i >= 0 ? 'pointer' : this.mode === 'flow' ? 'grab' : 'default';
  }

  private emitFocus(force = false, byUser = true): void {
    const id = this.specs[clamp(Math.round(this.focusTo), 0, Math.max(0, this.specs.length - 1))]?.id ?? null;
    if (id === this.focusId && !force) return;
    this.focusId = id;
    this.cb.onFocus(id, byUser);
  }

  /** 指针射线与每个料卷（圆柱）求交，返回最近的规格序号 */
  private pick(): number {
    if (!this.ptr.inside) return -1;
    const hh = VIEW_H / 2;
    const dir = [this.ptr.x * hh * (this.w / this.h), this.ptr.y * hh, -CAM_Z];
    let best = Infinity;
    let hit = -1;
    for (const b of this.bodies) {
      const c = b.cur;
      if (b.dying || c[S] < 0.05) continue;
      const inv = (vx: number, vy: number, vz: number) => {
        const cy = Math.cos(c[YAW]);
        const sy = Math.sin(c[YAW]);
        const x1 = cy * vx - sy * vz;
        const z1 = sy * vx + cy * vz;
        const cp = Math.cos(c[PITCH]);
        const sp = Math.sin(c[PITCH]);
        return [x1, cp * vy + sp * z1, -sp * vy + cp * z1];
      };
      const o = inv(-c[X], -c[Y], CAM_Z - c[Z]).map((v) => v / c[S]);
      const d = inv(dir[0], dir[1], dir[2]).map((v) => v / c[S]);
      const hw = 0.335;
      const test = (t: number) => {
        if (t <= 0 || t >= best) return;
        const x = o[0] + d[0] * t;
        const y = o[1] + d[1] * t;
        const z = o[2] + d[2] * t;
        if (Math.abs(z) <= hw + 1e-4 && x * x + y * y <= 1.0002) {
          best = t;
          hit = b.index;
        }
      };
      if (Math.abs(d[2]) > 1e-6) {
        test((hw - o[2]) / d[2]);
        test((-hw - o[2]) / d[2]);
      }
      const A = d[0] * d[0] + d[1] * d[1];
      const B = o[0] * d[0] + o[1] * d[1];
      const D = B * B - A * (o[0] * o[0] + o[1] * o[1] - 1);
      if (A > 1e-9 && D > 0) test((-B - Math.sqrt(D)) / A);
    }
    return hit;
  }

  // ---------- 布局 ----------

  /** 去掉四周 UI 占位后的可用区域（世界单位） */
  private area() {
    const u = VIEW_H / this.h;
    const W = this.w * u;
    const { top, right, bottom, left } = this.insets;
    return {
      u,
      cx: ((left - right) / 2) * u,
      cy: ((bottom - top) / 2) * u,
      w: W - (left + right) * u,
      h: VIEW_H - (top + bottom) * u,
    };
  }

  private relayout(): void {
    this.slotsDirty = false;
    const n = this.specs.length;
    const a = this.area();
    if (this.mode === 'wall') {
      // 选出能一屏放下的最大格子；放不下就固定最小尺寸并允许滚动
      const text = LABEL_H * a.u;
      const rowOf = (c: number) => c * 0.82 + text;
      let cell = 1.7;
      let cols = 1;
      for (; ; cell -= 0.03) {
        cols = Math.max(1, Math.floor(a.w / cell));
        if (Math.ceil(n / cols) * rowOf(cell) <= a.h || cell <= 1.2) break;
      }
      const rows = Math.ceil(n / cols);
      const rowH = rowOf(cell);
      const total = rows * rowH;
      this.labelW = (cell * 0.97) / a.u;
      this.scrollMax = Math.max(0, total - a.h);
      this.scrollTo = clamp(this.scrollTo, 0, this.scrollMax);
      const top = a.cy + Math.min(total, a.h) / 2;
      const usedCols = Math.min(n, cols);
      this.slots = this.specs.map((_, i) => ({
        x: a.cx + ((i % cols) - (usedCols - 1) / 2) * cell,
        y: top - Math.floor(i / cols) * rowH - cell * 0.42,
        s: cell * 0.36,
      }));
      // 侧板打开会重新排布，确保选中的那卷仍在可视范围内
      const sel = this.specs.findIndex((s) => s.id === this.selectedId);
      if (sel >= 0) {
        const y = this.slots[sel].y;
        const hi = a.cy + a.h / 2 - cell * 0.5 - y;
        const lo = a.cy - a.h / 2 + rowH - cell * 0.42 - y;
        this.scrollTo = clamp(clamp(this.scrollTo, Math.min(lo, hi), hi), 0, this.scrollMax);
      }
    }
  }

  private aim(b: Body): void {
    const t = b.to;
    if (b.dying) {
      t[S] = 0;
      t[Y] = b.cur[Y] - 0.6;
      t[Z] = b.cur[Z] - 0.6;
      return;
    }
    const count = Math.min(b.spec.rolls.length, MAX_STACK);
    const hovered = b.index === this.hover;
    const selected = b.spec.id === this.selectedId;
    const muted = this.selectedId !== null && !selected;

    if (this.mode === 'flow') {
      const a = this.area();
      const d = b.index - this.focus;
      const ad = Math.abs(d);
      const near = Math.min(1, ad);
      const w = 1 - near;
      const ease = near * near * (3 - 2 * near);
      const sign = Math.sign(d);
      const base = clamp(a.w * 0.135, 0.85, 1.22);
      const step = 0.56;
      t[S] = base * (1 - 0.2 * ease);
      t[X] =
        a.cx -
        this.stackShift * 0.42 +
        sign * (ease * (base * 1.8) + Math.max(0, ad - 1) * step) +
        (d > 0 ? this.stackShift * near : 0) +
        b.stack * 0.5 * base * w;
      t[Z] = -1.5 * ease - Math.max(0, ad - 1) * 0.22 - b.stack * (0.02 + 0.72 * base * w);
      t[YAW] = -0.34 * w - sign * ease * 1.08 + this.tilt.x * 0.3 * w;
      t[PITCH] = -this.tilt.y * 0.2 * w;
      t[SPIN] = -d * 1.1;
      // 同规格的其余卷只在聚焦时展开，平时收拢在第一卷里
      // 所有料卷沿同一基线排列
      t[Y] = FLOOR + 0.01 + t[S] + (hovered && ad > 0.5 ? 0.12 : 0);
      if (b.stack > 0) t[S] *= clamp(w * 2.2, 0.02, 1);
      t[DIM] = hovered ? 1 : (1 - 0.05 * Math.min(8, ad)) * (muted ? 0.5 : 1);
      return;
    }

    const slot = this.slots[b.index];
    if (!slot) return;
    // 卷数多时压缩间距，避免一摞太深挡住别的颜色
    const gap = Math.min(0.68, 1.7 / Math.max(1, count - 1));
    const px = this.ptr.x * (VIEW_H / 2) * (this.w / this.h);
    const py = this.ptr.y * (VIEW_H / 2);
    const y = slot.y + this.scroll;
    let rx = 0;
    let ry = 0;
    if (this.ptr.inside) {
      const dx = px - slot.x;
      const dy = py - y;
      const fall = Math.exp(-(dx * dx + dy * dy) / 2.6);
      rx = clamp(dx, -1, 1) * fall;
      ry = clamp(dy, -1, 1) * fall;
    }
    // 往前移时按透视比例收回坐标，料卷在屏幕上原地放大而不是被推向边缘
    const lift = selected ? 1.3 : hovered ? 0.9 : 0;
    const hold = (CAM_Z - lift) / CAM_Z;
    t[X] = (slot.x + b.stack * gap * 0.1 * slot.s) * hold;
    t[Y] = (y + b.stack * gap * 0.1 * slot.s) * hold;
    t[Z] = lift - b.stack * gap * slot.s;
    t[S] = slot.s * (selected ? 1.06 : hovered ? 1.035 : 1);
    t[YAW] = -0.3 + rx * 0.85;
    t[PITCH] = 0.1 - ry * 0.7;
    t[SPIN] = 0;
    t[DIM] = selected ? 1 : muted ? (hovered ? 0.85 : 0.4) : hovered ? 1 : b.spec.dim;
  }

  // ---------- 循环 ----------

  private kick(): void {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    this.raf = 0;
    const dt = Math.min(0.034, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    if (this.slotsDirty) this.relayout();
    const instant = REDUCED.matches;
    let busy = this.drag !== null;

    // 焦点、滚动、倾斜都走指数/弹簧跟随
    const fa = (this.focusTo - this.focus) * 120 - this.focusV * 19;
    this.focusV += fa * dt;
    this.focus += this.focusV * dt;
    if (instant || (Math.abs(this.focusTo - this.focus) < 0.0008 && Math.abs(this.focusV) < 0.004)) {
      this.focus = this.focusTo;
      this.focusV = 0;
    } else busy = true;

    const follow = (from: number, to: number, rate: number) => {
      const next = instant ? to : from + (to - from) * (1 - Math.exp(-rate * dt));
      if (Math.abs(to - next) < 0.0008) return to;
      busy = true;
      return next;
    };
    this.scroll = follow(this.scroll, this.scrollTo, 14);
    this.tilt.x = follow(this.tilt.x, this.ptr.inside ? this.ptr.x : 0, 7);
    this.tilt.y = follow(this.tilt.y, this.ptr.inside ? this.ptr.y : 0, 7);

    let shift = 0;
    this.specs.forEach((s, i) => {
      const w = Math.max(0, 1 - Math.abs(i - this.focus));
      if (w > 0) shift += w * (Math.min(s.rolls.length, MAX_STACK) - 1) * 0.42;
    });
    this.stackShift = shift;

    for (const b of this.bodies) {
      if (b.delay > 0 && !instant) {
        b.delay -= dt;
        busy = true;
        continue;
      }
      this.aim(b);
      const { cur, vel, to } = b;
      for (let c = 0; c < CH; c++) {
        const k = c === FILL ? 60 : c === SPIN ? 70 : 150;
        const damp = 2 * Math.sqrt(k) * (c === DIM || c === FILL ? 1 : 0.82);
        if (instant) {
          cur[c] = to[c];
          continue;
        }
        // 两次子步，保证掉帧时弹簧仍稳定
        for (let i = 0; i < 2; i++) {
          vel[c] += ((to[c] - cur[c]) * k - vel[c] * damp) * dt * 0.5;
          cur[c] += vel[c] * dt * 0.5;
        }
        if (Math.abs(vel[c]) > 0.004 || Math.abs(to[c] - cur[c]) > 0.0012) busy = true;
      }
    }
    const before = this.bodies.length;
    this.bodies = this.bodies.filter((b) => {
      const gone = b.dying && b.cur[S] < 0.03;
      if (gone) this.byRoll.delete(b.rollId);
      return !gone;
    });
    if (before !== this.bodies.length) busy = true;

    this.paint();
    if (busy) this.raf = requestAnimationFrame(this.frame);
  };

  private paint(): void {
    const n = this.bodies.length;
    if (this.data.length < n * FLOATS) this.data = new Float32Array((n + 16) * FLOATS);
    // 近的先画，倒影混合时深度测试才能正确剔除后面的
    const order = [...this.bodies].sort((p, q) => q.cur[Z] - p.cur[Z]);
    order.forEach((b, i) => {
      const c = b.cur;
      writeInstance(
        this.data,
        i,
        {
          x: c[X],
          y: c[Y],
          z: c[Z],
          scale: c[S],
          yaw: c[YAW],
          pitch: c[PITCH],
          spin: c[SPIN],
          fill: c[FILL],
          dim: c[DIM],
          refill: b.refill,
        },
        b.look,
      );
    });
    this.renderer.draw(this.data, n, { reflect: 0, floor: FLOOR, ambient: this.ambient });

    if (this.labels.size > 0) {
      for (const b of this.bodies) {
        if (b.stack !== 0) continue;
        const el = this.labels.get(b.spec.id);
        if (!el) continue;
        const c = b.cur;
        const k = (CAM_Z / (CAM_Z - c[Z])) * (this.h / VIEW_H);
        const x = this.w / 2 + c[X] * k;
        const y = this.h / 2 - (c[Y] - c[S] * 1.12) * k;
        el.style.opacity =
          this.selectedId === null || b.spec.id === this.selectedId
            ? '1'
            : b.index === this.hover
              ? '1'
              : '0.75';
        el.style.width = `${this.labelW.toFixed(0)}px`;
        el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translateX(-50%)`;
      }
    }
  }
}
