import { isFeed } from './feeds';

export const fixedLocation = (name: string) => name === '未分配' || isFeed(name);
const locationKey = (name: string) => name.trim().normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();

/** 位置名也是料卷上的关联键。禁止通过改名合并两个位置或伪装成机器槽位。 */
export function locationError(input: string, names: Iterable<string>, previous?: string): string {
  const name = input.trim();
  if (!name) return '请输入位置名称';
  if (/[\u0000-\u001f\u007f]/.test(name)) return '位置名称不能包含换行或制表符';
  const key = locationKey(name);
  if (fixedLocation(key.replace(/^ams /, 'AMS '))) return '这个名称由系统使用，请换一个';
  for (const other of names) {
    if (other !== previous && locationKey(other) === key) return '已有同名位置，请换一个';
  }
  return '';
}
