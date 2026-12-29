// 应用图标“打印层纹”，用 npm run icon 生成各尺寸。
// 1024 画布，主体 824，连续曲率圆角，与 macOS 图标模板一致；小尺寸换成更粗、更少的线，保证看得清。
const O = 100,
  S = 824,
  R = 185.4;

function squircle(x, y, w, r) {
  const [a, b, c, d, e, f, g, h, i] = [
    1.52866483, 1.08849323, 0.86840689, 0.66993427, 0.065496, 0.63149399, 0.074911, 0.37282392, 0.16905899,
  ].map((v) => v * r);
  const X = x + w,
    Y = y + w;
  return `M${x + a} ${y}L${X - a} ${y}C${X - b} ${y} ${X - c} ${y} ${X - d} ${y + e}L${X - f} ${y + g}C${X - h} ${y + i} ${X - i} ${y + h} ${X - g} ${y + f}C${X} ${y + c} ${X} ${y + b} ${X} ${y + a}L${X} ${Y - a}C${X} ${Y - b} ${X} ${Y - c} ${X - e} ${Y - d}L${X - g} ${Y - f}C${X - i} ${Y - h} ${X - h} ${Y - i} ${X - f} ${Y - g}C${X - c} ${Y} ${X - b} ${Y} ${X - a} ${Y}L${x + a} ${Y}C${x + b} ${Y} ${x + c} ${Y} ${x + d} ${Y - e}L${x + f} ${Y - g}C${x + h} ${Y - i} ${x + i} ${Y - h} ${x + g} ${Y - f}C${x} ${Y - c} ${x} ${Y - b} ${x} ${Y - a}L${x} ${y + a}C${x} ${y + b} ${x} ${y + c} ${x + e} ${y + d}L${x + g} ${y + f}C${x + i} ${y + h} ${x + h} ${y + i} ${x + f} ${y + g}C${x + c} ${y} ${x + b} ${y} ${x + a} ${y}Z`;
}

// 过点曲线：Catmull-Rom 转三次贝塞尔
const curve = (p) =>
  p
    .slice(1)
    .map((b, i) => {
      const a = p[i],
        z = p[i - 1] ?? a,
        n = p[i + 2] ?? b;
      return `C${a[0] + (b[0] - z[0]) / 6} ${a[1] + (b[1] - z[1]) / 6} ${b[0] - (n[0] - a[0]) / 6} ${b[1] - (n[1] - a[1]) / 6} ${b[0]} ${b[1]}`;
    })
    .join('');
const rev = (p) => [...p].reverse();
const shape = (...parts) =>
  `M${parts[0][0].join(' ')}${parts.map((p, i) => (i ? `L${p[0].join(' ')}` : '') + curve(p)).join('')}Z`;

// 轮廓：左上 / 左棱 / 左下，右上 / 右棱 / 右下；e1-e4 是两道扭转棱的边
const lt = [
  [386, 224],
  [318, 274],
  [262, 326],
  [231, 382],
  [229, 432],
  [253, 488],
];
const lb = [
  [253, 488],
  [217, 540],
  [210, 588],
  [230, 642],
  [266, 688],
];
const lc = [
  [266, 688],
  [318, 738],
  [390, 800],
];
const rt = [
  [642, 224],
  [700, 266],
  [752, 312],
];
const rb = [
  [752, 312],
  [796, 366],
  [814, 428],
  [788, 507],
];
const rc = [
  [788, 507],
  [811, 560],
  [806, 624],
  [764, 692],
  [646, 800],
];
const e1 = [
  [528, 224],
  [500, 284],
  [420, 354],
  [330, 422],
  [253, 488],
];
const e2 = [
  [573, 224],
  [560, 292],
  [494, 362],
  [398, 438],
  [300, 522],
  [254, 600],
  [266, 688],
];
const e3 = [
  [752, 312],
  [776, 380],
  [752, 446],
  [664, 534],
  [560, 624],
  [480, 706],
  [451, 800],
];
const e4 = [
  [788, 507],
  [716, 580],
  [616, 658],
  [534, 732],
  [498, 800],
];
const FACE = {
  a: shape(e1, rev(lt)),
  b: shape(
    e2,
    lc,
    [
      [390, 800],
      [451, 800],
    ],
    rev(e3),
    rev(rt),
  ),
  c: shape(
    e4,
    [
      [498, 800],
      [646, 800],
    ],
    rev(rc),
  ),
};
const RIBS = [
  shape(e1, lb, rev(e2)),
  shape(
    e3,
    [
      [451, 800],
      [498, 800],
    ],
    rev(e4),
    rev(rb),
  ),
];

// 每个像素尺寸的画法：pitch 层高，face / dark 亮面和暗面的线宽，rib 棱的线宽（等于 pitch 即实心）
const STYLE = {
  16: { scale: 1.16, solid: true },
  32: { scale: 1.12, pitch: 96, face: 40, dark: 40, rib: 96, darkFill: '#7d838e' },
  64: { scale: 1.06, pitch: 64, face: 30, dark: 18, rib: 64 },
  128: { scale: 1.02, pitch: 48, face: 22, dark: 12, rib: 40 },
  256: { scale: 1, pitch: 34, face: 15, dark: 8, rib: 28 },
};

function iconSvg(px) {
  const s = STYLE[px] ?? STYLE[256];
  const body = squircle(O, O, S, R);
  const T = (y) => 512 + (y - 512) * s.scale;
  // 线条在画布坐标里画，小尺寸时正好落在整像素上
  const rows = (h) => {
    const top = Math.ceil(T(224) / (1024 / px)) * (1024 / px),
      out = [];
    for (let y = top + s.pitch / 2; y < T(800) + s.pitch / 2; y += s.pitch)
      out.push(`<rect x="100" y="${y - h / 2}" width="824" height="${h}"/>`);
    return out.join('');
  };
  const tf = `transform="translate(512 512) scale(${s.scale}) translate(-512 -512)"`;
  const clip = (id, d) => `<clipPath id="${id}"><path d="${d}" ${tf}/></clipPath>`;
  const art = s.solid
    ? `<g ${tf}><path d="${FACE.a}" fill="#8d939e"/><path d="${FACE.b}" fill="#5c626d"/><path d="${FACE.c}" fill="#434852"/>${RIBS.map((d) => `<path d="${d}" fill="#fff" stroke="#fff" stroke-width="22"/>`).join('')}</g>`
    : `<g clip-path="url(#a)" fill="#fff">${rows(s.face)}</g><g clip-path="url(#b)" fill="#fff">${rows(s.face)}</g><g clip-path="url(#c)" fill="${s.darkFill ?? '#fff'}">${rows(s.dark)}</g>${RIBS.map((_, i) => `<g clip-path="url(#r${i})" fill="#fff">${s.rib >= s.pitch ? '<rect width="1024" height="1024"/>' : rows(s.rib)}</g>`).join('')}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 1024 1024"><defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#26292f"/><stop offset="1" stop-color="#0d0e11"/></linearGradient>
<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".34"/><stop offset=".25" stop-color="#fff" stop-opacity="0"/></linearGradient>
<filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000" flood-opacity=".3"/></filter>
<clipPath id="body"><path d="${body}"/></clipPath>${Object.entries(FACE)
    .map(([k, d]) => clip(k, d))
    .join('')}${RIBS.map((d, i) => clip(`r${i}`, d)).join('')}</defs>
<path d="${body}" fill="url(#bg)" filter="url(#sh)"/>${art}<g clip-path="url(#body)"><path d="${body}" fill="none" stroke="url(#rim)" stroke-width="6"/></g></svg>`;
}

if (typeof module !== 'undefined') module.exports = { iconSvg };
