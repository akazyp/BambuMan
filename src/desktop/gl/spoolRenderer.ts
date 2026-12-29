/**
 * 极简 WebGL2 料卷渲染器：一份几何体 + 实例化绘制，不依赖任何 3D 库。
 * 料卷半径为 1，轴向为 Z；绕线外径由实例的 fill（余量）在顶点着色器里算出。
 */
import { hexToRgb } from '@shared/colorUtils';
import type { FilamentFinish } from '@shared/types';
import { DEFAULT_AMOUNT, defaultSpeck, type Look } from '../look';

/** 每实例 20 个 float：pos+scale | yaw,pitch,fill,dim | color1+finish | color2+refill | spin, color3, speck, amount(+2 = 渐变) */
export const FLOATS = 20;
export const FOV = (26 * Math.PI) / 180;
export const CAM_Z = 13;
/** z=0 平面上的可视高度（世界单位） */
export const VIEW_H = 2 * CAM_Z * Math.tan(FOV / 2);

const FINISH_ID: Record<FilamentFinish, number> = {
  glossy: 0,
  matte: 1,
  silk: 2,
  metallic: 3,
  sparkle: 4,
  translucent: 5,
  glow: 6,
  cf: 7,
  gf: 8,
  wood: 9,
  marble: 10,
};

/** 外观编码成 GPU 数据；颜色打包进 24 位，float32 可以无损存下 */
export interface PackedLook {
  c1: number[];
  c2: number[];
  finish: number;
  c3: number;
  speck: number;
  amount: number;
}

const rgb01 = (hex: string) => {
  const { r, g, b } = hexToRgb(hex);
  return [r / 255, g / 255, b / 255];
};
const pack24 = (hex: string) => {
  const { r, g, b } = hexToRgb(hex);
  return r * 65536 + g * 256 + b;
};

export function packLook(look: Look): PackedLook {
  return {
    c1: rgb01(look.hex),
    c2: rgb01(look.secondaryHex ?? look.hex),
    finish: FINISH_ID[look.finish ?? 'glossy'] ?? 0,
    c3: look.secondaryHex && look.thirdHex ? pack24(look.thirdHex) : -1,
    speck: pack24(look.speck ?? defaultSpeck(look.finish, look.hex)),
    amount:
      Math.min(1, Math.max(0, look.amount ?? DEFAULT_AMOUNT)) + (look.gradient && look.secondaryHex ? 2 : 0),
  };
}

export interface Pose {
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
  pitch: number;
  spin: number;
  fill: number;
  dim: number;
  refill: boolean;
}

export function writeInstance(out: Float32Array, i: number, p: Pose, l: PackedLook): void {
  out.set(
    [
      p.x,
      p.y,
      p.z,
      Math.max(0.0001, p.scale),
      p.yaw,
      p.pitch,
      p.fill,
      p.dim,
      l.c1[0],
      l.c1[1],
      l.c1[2],
      l.finish,
      l.c2[0],
      l.c2[1],
      l.c2[2],
      p.refill ? 1 : 0,
      p.spin,
      l.c3,
      l.speck,
      l.amount,
    ],
    i * FLOATS,
  );
}

const SEGMENTS = 96;

// [part, r0, z0, r1, z1, 径向法线, 轴向法线]；r = -1 表示“当前绕线外径”
const STRIPS: number[][] = [
  [0, -1, -0.28, -1, 0.28, 1, 0],
  [1, 0.3, 0.28, -1, 0.28, 0, 1],
  [1, 0.3, -0.28, -1, -0.28, 0, -1],
  [2, 0.27, 0.335, 1, 0.335, 0, 1],
  [2, 0.27, 0.295, 1, 0.295, 0, -1],
  [2, 0.27, -0.335, 1, -0.335, 0, -1],
  [2, 0.27, -0.295, 1, -0.295, 0, 1],
  [3, 1, 0.295, 1, 0.335, 1, 0],
  [3, 1, -0.335, 1, -0.295, 1, 0],
  [4, 0.27, -0.335, 0.27, 0.335, -1, 0],
];

const VERT = `#version 300 es
layout(location=0) in vec4 aP;
layout(location=1) in vec3 aQ;
layout(location=2) in vec4 i0;
layout(location=3) in vec4 i1;
layout(location=4) in vec4 i2;
layout(location=5) in vec4 i3;
layout(location=6) in vec4 i4;
uniform vec2 uProj;
uniform float uCam;
uniform float uMirror;
uniform float uFloor;
out vec3 vN; out vec3 vT; out vec3 vA; out vec3 vW; out vec3 vL;
flat out vec4 vC1; flat out vec4 vC2; flat out vec4 vC3; flat out vec4 vSp; flat out vec3 vI; flat out int vPart;
vec3 unpack(float v){ return vec3(floor(v / 65536.), mod(floor(v / 256.), 256.), mod(v, 256.)) / 255.; }
void main(){
  float fill = i1.z, refill = i3.w;
  float r = aP.z < 0. ? sqrt(mix(.16, .8464, clamp(fill,0.,1.))) : aP.z;
  float z = aP.w;
  int part = int(aQ.x + .5);
  if (part == 4 && refill > .5) { r = .3; z = clamp(z, -.28, .28); }
  vec3 l = vec3(aP.xy * r, z);
  vec3 n = vec3(aP.xy * aQ.y, aQ.z);
  vec3 t = vec3(-aP.y, aP.x, 0.);
  float cs = cos(i4.x), sn = sin(i4.x), cp = cos(i1.y), sp = sin(i1.y), cy = cos(i1.x), sy = sin(i1.x);
  mat3 S = mat3(cs,sn,0., -sn,cs,0., 0.,0.,1.);
  mat3 P = mat3(1.,0.,0., 0.,cp,sp, 0.,-sp,cp);
  mat3 Y = mat3(cy,0.,-sy, 0.,1.,0., sy,0.,cy);
  mat3 M = Y * P * S;
  vec3 w = M * l * i0.w + i0.xyz;
  vN = M * n; vT = M * t; vA = M * vec3(0.,0.,1.);
  if (uMirror > .5) { w.y = 2. * uFloor - w.y; vN.y = -vN.y; vT.y = -vT.y; vA.y = -vA.y; }
  vW = w; vL = l;
  vC1 = i2; vC2 = i3;
  vC3 = i4.y < 0. ? vec4(0.) : vec4(unpack(i4.y), 1.);
  vSp = vec4(unpack(i4.z), i4.w);
  vI = vec3(fill, i1.w, i0.w); vPart = part;
  float d = uCam - w.z;
  gl_Position = vec4(w.xy * uProj, d - 2., d);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vT; in vec3 vA; in vec3 vW; in vec3 vL;
flat in vec4 vC1; flat in vec4 vC2; flat in vec4 vC3; flat in vec4 vSp; flat in vec3 vI; flat in int vPart;
uniform float uCam;
uniform float uMirror;
uniform float uFloor;
uniform float uReflect;
uniform vec3 uAmb;
out vec4 o;
vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1.,0.)), f.x), mix(hash(i + vec2(0.,1.)), hash(i + vec2(1.,1.)), f.x), f.y);
}
// 大小、位置、形状都随机的斑点；aa 为一个像素对应的宽度
float specks(vec2 p, float dens, float aa){
  vec2 i = floor(p), f = fract(p);
  vec2 c = .3 + .4 * vec2(hash(i + 17.), hash(i + 43.));
  float rad = mix(.1, .34, hash(i + 71.));
  float d = length((f - c) * vec2(1., mix(1., 1.9, hash(i + 5.))));
  return step(1. - dens, hash(i)) * (1. - smoothstep(rad - aa, rad + aa, d));
}
vec3 ramp(float t){
  if (vC3.a > .5) {
    t = fract(t) * 3.;
    float k = smoothstep(.2, .8, fract(t));
    return t < 1. ? mix(vC1.rgb, vC2.rgb, k) : t < 2. ? mix(vC2.rgb, vC3.rgb, k) : mix(vC3.rgb, vC1.rgb, k);
  }
  return mix(vC1.rgb, vC2.rgb, smoothstep(.2, .8, abs(fract(t) * 2. - 1.)));
}
void main(){
  float refill = vC2.w, fin = vC1.w;
  vec3 N = normalize(vN), V = normalize(vec3(0.,0.,uCam) - vW), T = normalize(vT), A = normalize(vA);
  if (dot(N,V) < 0.) N = -N;
  float r = length(vL.xy), cov = 1.;
  vec3 base; float spec = .3, gloss = 70., metal = 0., aniso = 1.;
  bool wound = false;

  if (vPart == 2) {
    if (refill > .5) discard;
    float aa = fwidth(r) + 1e-4;
    float a = atan(vL.y, vL.x);
    float k = abs(mod(a + 1.0472, 2.0944) - 1.0472);
    float w = r * sin(min(k, 1.57));
    float rim = smoothstep(.93 - aa, .93 + aa, r);
    float hub = 1. - smoothstep(.43 - aa, .43 + aa, r);
    float spoke = 1. - smoothstep(.03 - aa, .03 + aa, w);
    cov = max(max(rim, hub), spoke);
    if (cov < .03) discard;
    base = lin(vec3(.27,.28,.305)); spec = .1; gloss = 30.;
  } else if (vPart == 3) {
    if (refill > .5) discard;
    base = lin(vec3(.36,.37,.40)); spec = .25; gloss = 30.;
  } else if (vPart == 4) {
    base = refill > .5 ? lin(vec3(.60,.49,.35)) : lin(vec3(.17,.175,.19)); spec = 0.;
  } else if (vPart == 1 && r < .4) {
    base = refill > .5 ? lin(vec3(.72,.59,.42)) : lin(vec3(.2,.205,.22)); spec = .04;
  } else if (vPart == 0 && vI.x < .004) {
    base = refill > .5 ? lin(vec3(.72,.59,.42)) : lin(vec3(.24,.245,.26)); spec = .1;
  } else {
    if (vI.x < .004) discard;
    wound = true;
    float side = vPart == 0 ? 1. : 0.;
    vec2 dirL = vL.xy / max(r, .01);
    float amount = mod(vSp.w, 2.);
    if (vSp.w > 1.5) {
      // 渐变料：颜色沿长度变化，绕起来就是一圈圈的色环
      base = lin(ramp((r - .4) * 2.9 + side * vL.z * .55));
    } else if (vC3.a > .5) {
      base = lin(ramp(atan(vL.y, vL.x) / 6.28318 + 1.1));
    } else {
      // 拼色料：同轴并排的两种颜色，随角度变化
      base = lin(mix(vC1.rgb, vC2.rgb, smoothstep(-.3, .3, dot(dirL, vec2(.8, .6)))));
    }
    vec3 speck = lin(vSp.rgb);
    // 一圈圈线材的沟槽；太小看不清时自动淡出，避免摩尔纹
    float ph = (side > .5 ? vL.z : r) / .0195 * 6.28318;
    float vis = 1. - smoothstep(.7, 2.2, fwidth(ph));
    vec3 dir = side > .5 ? A : normalize(cross(T, A));
    N = normalize(N + dir * cos(ph) * .34 * vis);
    base *= 1. - .2 * vis * (.5 + .5 * sin(ph));
    vec2 uv = side > .5 ? vec2(atan(vL.y, vL.x) * r * 40., vL.z * 40.) : vL.xy * 40.;
    float px = length(fwidth(vL)) * 40.;

    if (fin < .5) { spec = .2; gloss = 84.; }
    else if (fin < 1.5) { spec = .035; gloss = 14.; }
    else if (fin < 2.5) { spec = .85; gloss = 34.; metal = .55; }
    else if (fin < 3.5) { spec = .75; gloss = 42.; metal = .7; }
    else if (fin < 4.5) {
      float h = hash(floor(uv * 1.6));
      spec = .16; gloss = 60.;
      base += speck * step(1. - .02 - .13 * amount, h) * (.25 + .75 * pow(.5 + .5 * sin(h * 900. + dot(V.xy, vec2(60.,47.))), 6.));
    }
    else if (fin < 5.5) { spec = .5; gloss = 90.; base = mix(base, vec3(1.), .1); }
    else if (fin < 6.5) { spec = .12; gloss = 20.; base *= 1.18; }
    else if (fin < 8.5) { spec = .14; gloss = 22.; base += (hash(floor(uv * vec2(1.,3.))) - .5) * .03; }
    else if (fin < 9.5) {
      // 每圈线材的深浅各不相同，沿圆周缓慢变化，形成木纹
      spec = .05; gloss = 14.;
      float ring = floor((side > .5 ? vL.z : r) / .026);
      float g = vnoise(dirL * 3.2 + hash(vec2(ring, 3.)) * 60.) * .75 + vnoise(dirL * 14. + ring * 7.) * .25;
      base = mix(base, speck, smoothstep(.75 - .5 * amount, 1.05 - .35 * amount, g));
    }
    else {
      spec = .03; gloss = 14.;
      float d = .06 + .5 * amount * amount + .16 * amount;
      float m = max(specks(uv * .55, d * .7, px * .55), max(specks(uv * 1.1 + 9., d, px * 1.1) * .9, specks(uv * 2.3 + 31., d, px * 2.3) * .6));
      base = mix(base, speck, m);
    }
  }

  vec3 L = normalize(vec3(-.45,.75,.9)), L2 = normalize(vec3(.95,.15,.45));
  float d1 = max(0., (dot(N,L) + .25) / 1.25), d2 = max(0., dot(N,L2));
  vec3 col = base * (.36 + .66 * d1 + .16 * d2);

  // 沿绕线方向的各向异性高光：像黑胶唱片一样的光楔，黑色料也看得出形体
  vec3 H = normalize(L + V), H2 = normalize(L2 + V);
  float s1, s2;
  if (wound) {
    float a1 = dot(T,H), a2 = dot(T,H2);
    s1 = pow(max(0., 1. - a1 * a1), gloss * .5) * smoothstep(0., .4, d1);
    s2 = pow(max(0., 1. - a2 * a2), gloss * .5) * smoothstep(0., .4, d2) * .4;
  } else {
    s1 = pow(max(0., dot(N,H)), gloss); s2 = 0.;
  }
  vec3 tint = mix(vec3(1.), base / max(.08, max(base.r, max(base.g, base.b))), metal);
  col += tint * (s1 + s2) * spec * .5;

  float fr = pow(1. - max(0., dot(N,V)), 3.);
  col += (uAmb * .5 + .1) * fr * .42;

  col = pow(clamp(col, 0., 1.), vec3(.4545)) * vI.y;
  float alpha = cov;
  if (uMirror > .5) {
    float depth = (uFloor - vW.y) / 1.7;
    alpha = cov * uReflect * pow(clamp(1. - depth, 0., 1.), 2.);
    o = vec4(col * alpha, alpha);
  } else {
    o = vec4(col, alpha);
  }
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    throw new Error(`shader: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

export class SpoolRenderer {
  private readonly gl: WebGL2RenderingContext;
  private prog!: WebGLProgram;
  private vao!: WebGLVertexArrayObject;
  private instBuf!: WebGLBuffer;
  private indexCount = 0;
  private uni: Record<string, WebGLUniformLocation | null> = {};

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: 'low-power',
    });
    if (!gl) throw new Error('WebGL2 不可用');
    this.gl = gl;
    this.init();
  }

  /** 首次创建与上下文恢复后都会调用 */
  init(): void {
    const gl = this.gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`link: ${gl.getProgramInfoLog(prog)}`);
    }
    this.prog = prog;
    for (const name of ['uProj', 'uCam', 'uMirror', 'uFloor', 'uReflect', 'uAmb']) {
      this.uni[name] = gl.getUniformLocation(prog, name);
    }

    const verts: number[] = [];
    const idx: number[] = [];
    for (const [part, r0, z0, r1, z1, nr, nz] of STRIPS) {
      const start = verts.length / 7;
      for (let i = 0; i <= SEGMENTS; i++) {
        const a = (i / SEGMENTS) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        verts.push(c, s, r0, z0, part, nr, nz, c, s, r1, z1, part, nr, nz);
        if (i < SEGMENTS) {
          const k = start + i * 2;
          idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        }
      }
    }
    this.indexCount = idx.length;

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

    this.instBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    for (let i = 0; i < 5; i++) {
      gl.enableVertexAttribArray(2 + i);
      gl.vertexAttribPointer(2 + i, 4, gl.FLOAT, false, FLOATS * 4, i * 16);
      gl.vertexAttribDivisor(2 + i, 1);
    }
    gl.bindVertexArray(null);
  }

  resize(cssW: number, cssH: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  draw(data: Float32Array, count: number, opts: { reflect: number; floor: number; ambient: number[] }): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const { width, height } = this.canvas;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (count === 0) return;

    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * FLOATS), gl.DYNAMIC_DRAW);

    const f = 1 / Math.tan(FOV / 2);
    gl.uniform2f(this.uni.uProj, f / (width / height), f);
    gl.uniform1f(this.uni.uCam, CAM_Z);
    gl.uniform1f(this.uni.uFloor, opts.floor);
    gl.uniform1f(this.uni.uReflect, opts.reflect);
    gl.uniform3f(this.uni.uAmb, opts.ambient[0], opts.ambient[1], opts.ambient[2]);
    gl.enable(gl.DEPTH_TEST);

    if (opts.reflect > 0.01) {
      gl.uniform1f(this.uni.uMirror, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, count);
      gl.disable(gl.BLEND);
      gl.clear(gl.DEPTH_BUFFER_BIT);
    }

    gl.uniform1f(this.uni.uMirror, 0);
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, count);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
