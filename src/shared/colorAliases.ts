/**
 * 颜色的中英文叫法。标签上常常只印英文，目录里多是中文，靠它对上号。
 * 每组第一个是通用中文名，其余是同义的中文或英文叫法。
 */
const GROUPS: string[][] = [
  ['黑色', '黑', '纯黑', 'black', 'solid black', 'pure black'],
  ['白色', '白', '纯白', 'white', 'solid white', 'pure white'],
  ['灰色', '灰', 'grey', 'gray', 'solid grey', 'solid gray'],
  ['红色', '红', '大红', '正红', 'red', 'solid red'],
  ['黄色', '黄', 'yellow', 'solid yellow'],
  ['蓝色', '蓝', 'blue', 'solid blue'],
  ['绿色', '绿', 'green', 'solid green'],
  ['橙色', '橙', '橘色', 'orange', 'solid orange'],
  ['紫色', '紫', 'purple', 'violet', 'solid purple'],
  ['粉色', '粉', '粉红', '粉红色', 'pink', 'solid pink'],
  ['棕色', '棕', '褐色', 'brown'],
  ['青色', '青', 'cyan'],
  ['银色', '银', 'silver'],
  ['金色', '金', '黄金色', 'gold'],
  ['米色', '米黄', '米白', 'beige'],
  ['肤色', 'skin', 'flesh', 'light skin'],
  ['透明', '透明色', '本色', '自然色', '原色', 'transparent', 'clear', 'natural'],
  ['冷白', '冷白色', 'cold white', 'cool white'],
  ['暖白', '暖白色', 'warm white'],
  ['瓷白色', '瓷白', 'ceramic', 'ceramic white'],
  ['玉石白', 'jade white'],
  ['骨白色', '骨头白', '骨白', 'bone white'],
  ['象牙白', 'ivory', 'ivory white'],
  ['奶油白', '奶白', 'cream white', 'milky white', 'cream'],
  ['深灰', '深灰色', 'dark grey', 'dark gray'],
  ['浅灰', '浅灰色', 'light grey', 'light gray'],
  ['水泥灰', 'concrete grey', 'concrete gray', 'cement grey', 'cement gray'],
  ['浅蓝', '浅蓝色', 'light blue'],
  ['深蓝', '深蓝色', '藏青', '藏青色', 'dark blue', 'navy', 'navy blue'],
  ['天空蓝', '天蓝色', '天蓝', '天青', 'sky blue', 'azure', 'azure blue'],
  ['晴空蓝', 'clear sky blue'],
  ['冰蓝色', '冰蓝', 'ice blue'],
  ['湖水蓝', '湖蓝', 'lake blue'],
  ['宝石蓝', 'sapphire', 'sapphire blue'],
  ['克莱因蓝', 'klein blue'],
  ['钴蓝色', 'cobalt blue'],
  ['皇家蓝', 'royal blue'],
  ['深空蓝', 'space blue'],
  ['雾霾蓝', 'haze blue'],
  ['淡彩蓝', 'pastel blue'],
  ['深青蓝', 'dark teal'],
  ['蓝绿色', 'teal'],
  ['长春花蓝', '佩里蓝', 'very peri', 'vinca blue'],
  ['薄荷绿', 'mint', 'mint green'],
  ['橄榄绿', 'olive', 'olive green'],
  ['草绿', '草绿色', 'grass green'],
  ['嫩绿', 'peak green', 'light green'],
  ['深绿色', '墨绿色', '墨绿', 'dark green'],
  ['松绿', '松绿色', 'pine green'],
  ['军绿色', '军绿', 'army green'],
  ['抹茶绿', 'matcha', 'matcha green'],
  ['芥子绿', 'mustard green'],
  ['苹果绿', 'apple green'],
  ['大地绿', 'earth green'],
  ['开心果绿', 'pistachio', 'pistachio green'],
  ['鼠尾草绿', 'sage', 'sage green'],
  ['荧光绿', 'fluorescent green', 'neon green'],
  ['樱桃红', 'cherry red'],
  ['消防红', '消防车红', 'fire engine red', 'fire red'],
  ['深红', '深红色', '暗红', '暗红色', 'dark red', 'crimson', 'crimson red'],
  ['浅红', '浅红色', 'light red'],
  ['草莓红', 'strawberry red'],
  ['深紫', '深紫色', 'dark purple'],
  ['浅粉', '浅粉色', 'light pink'],
  ['深棕', '深棕色', 'dark brown'],
  ['珍珠白', 'pearl white'],
  ['海盐蓝', 'sea salt blue'],
  ['科技蓝', 'technology blue', 'tech blue'],
  ['荧光黄', 'fluorescent yellow', 'neon yellow'],
  ['荧光红', 'fluorescent red', 'neon red'],
  ['荧光橙', 'fluorescent orange', 'neon orange'],
  ['荧光蓝', 'fluorescent blue', 'neon blue'],
  ['砖红', '砖红色', 'brick red'],
  ['酒红色', '酒红', 'wine red'],
  ['勃艮第红', 'burgundy', 'burgundy red'],
  ['品红色', '品红', '洋红', 'magenta'],
  ['玫红色', '玫红', '桃红', 'fuchsia', 'hot pink'],
  ['樱花粉', 'sakura pink', 'sakura'],
  ['蜜桃粉', '桃粉', '桃子粉', 'peach', 'peach pink', 'peach fuzz'],
  ['水粉色', 'lilac pink'],
  ['裸粉色', 'nude pink'],
  ['珊瑚粉', 'coral pink'],
  ['珊瑚橘', 'coral', 'coral orange'],
  ['阳光橙', 'sunny orange'],
  ['杏橘', '杏色', 'apricot'],
  ['柠檬黄', 'lemon', 'lemon yellow'],
  ['明黄色', '明黄', 'vivid yellow', 'bright yellow'],
  ['杏仁黄', 'almond yellow'],
  ['奶黄色', 'cream yellow'],
  ['丁香紫', 'lilac'],
  ['淡紫色', '浅紫', 'light purple'],
  ['薰衣草紫', '薰衣草', 'lavender', 'lavender purple'],
  ['梅子紫', 'plum', 'plum purple'],
  ['葡萄紫', 'grape', 'grape purple'],
  ['芋泥紫', '香芋紫', 'taro', 'taro purple'],
  ['咖棕色', '咖啡色', '咖啡棕', 'coffee', 'coffee brown'],
  ['巧克力', '巧克力色', 'chocolate', 'chocolate brown'],
  ['浅棕', 'light brown'],
  ['浅卡其', 'light khaki'],
  ['卡其', '卡其色', 'khaki'],
  ['橡木色', '橡木', 'oak'],
  ['原木', '木色', '原木色', 'wood', 'wood color'],
  ['枫木', 'maple'],
  ['胡桃木', 'walnut'],
  ['樱桃木', 'cherry wood'],
  ['栗黑色', 'roasted chestnut', 'roasted chestnut black'],
  ['暗夜黑', 'midnight', 'midnight black'],
  ['炭黑', '炭黑色', 'charcoal', 'charcoal black'],
  ['削光金', 'matte gold'],
  ['红铜色', '红铜', '铜色', 'copper', 'red copper'],
  ['青铜色', '青铜', '古铜', 'bronze'],
  ['玫瑰金', 'rose gold'],
  ['摩卡慕斯棕', 'mocha mousse', 'mocha'],
];

export const normalizeName = (s: string): string => s.toLowerCase().replace(/[\s\-_·./、,，]+/g, '');

const groupOf = new Map<string, string[]>();
for (const g of GROUPS)
  for (const n of g) if (!groupOf.has(normalizeName(n))) groupOf.set(normalizeName(n), g);

/** 一个颜色名的所有叫法（含自身），长的在前 */
export function colorNames(...names: Array<string | undefined>): string[] {
  const out = new Set<string>();
  for (const n of names) {
    if (!n) continue;
    out.add(n);
    for (const x of groupOf.get(normalizeName(n)) ?? []) out.add(x);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** 两个颜色名是否指同一种颜色 */
export function sameColorName(a: string, b: string): boolean {
  const [x, y] = [normalizeName(a), normalizeName(b)];
  if (!x || !y) return false;
  return x === y || (groupOf.has(x) && groupOf.get(x) === groupOf.get(y));
}

/** 通用中文名，如 “Sky Blue” -> 天空蓝；不认识时返回 undefined */
export const commonColorName = (s: string): string | undefined => {
  const x = normalizeName(s);
  return x ? groupOf.get(x)?.[0] : undefined;
};

/** 全部叫法，长的在前，用于在整段文字里找颜色 */
export const ALL_COLOR_NAMES: string[] = GROUPS.flat().sort((a, b) => b.length - a.length);
