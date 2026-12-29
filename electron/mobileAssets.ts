import fs from 'node:fs';
import path from 'node:path';

interface Entry {
  file: string;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
  assets?: string[];
}

/** 随 Vite 产物生成白名单。仅公开手机入口可达的静态资源，不向局域网代理开发服务器。 */
export function mobileAssets(root: string) {
  const allowed = new Set<string>(['/mobile.html']);
  const entries: Record<string, Entry> = JSON.parse(fs.readFileSync(path.join(root, 'entries.json'), 'utf8'));
  const visited = new Set<string>();
  function visit(name: string) {
    if (visited.has(name)) return;
    visited.add(name);
    const item = entries[name];
    if (!item || typeof item.file !== 'string') throw new Error('缺少手机页面资源清单，请重新构建');
    for (const file of [item.file, ...(item.css ?? []), ...(item.assets ?? [])]) {
      if (file === 'mobile.html') continue;
      if (!/^assets\/[A-Za-z0-9_-]+\.(js|css|svg|png|jpe?g|woff2?)$/.test(file))
        throw new Error('无效的手机页面资源');
      allowed.add('/' + file);
    }
    for (const chunk of [...(item.imports ?? []), ...(item.dynamicImports ?? [])]) visit(chunk);
  }
  visit('mobile.html');
  return allowed;
}
