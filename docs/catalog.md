# 色卡目录与来源

公开版本把产品目录与用户库存分开。目录可离线查询。目录记录表示一种可核对的款式，库存里的每一卷有自己的重量、包装、状态和位置。没有色卡的品牌仍能手工添加耗材。

| 品牌 | 1.2.0 内置款数 | 上游 |
| --- | ---: | --- |
| 拓竹 Bambu Lab | 342 | Bambu Studio |
| 三绿 SUNLU | 588 | Open Filament Database |
| 宝利美 Polymaker | 551 | Open Filament Database |
| 易生 eSUN | 445 | Open Filament Database |
| 创想三维 Creality | 170 | Open Filament Database |
| JAYO | 85 | Open Filament Database |
| R3D | 41 | SpoolmanDB |
| 彩多屋 CaiLab | 38 | Open Filament Database |
| 大简 GreatSimple、兰博 Lanbo | 0 | 可手工添加 |
| **共计** | **2,260** | **8 个已有色卡的品牌** |

## 选取和匹配

- 拓竹色卡来自固定提交的 `filaments_color_codes.json`。应用为颜色、系列和材质建立本地映射，编号按字符串处理。生成器下载后会检查原始文件的 SHA-256。
- 第三方的 1,918 款数据选自两个公开目录。Open Filament Database 保留在售、色值有效的 1.75 mm 规格，净重至少 250 g。同一颜色优先取常见的 1 kg 带盘规格，再参考商品编号和条码。SpoolmanDB 选用 R3D 中提供 1.75 mm、1 kg 规格的款式。
- 对重复的商品编号和条码，生成器移除存在歧义的自动关联。条码需要通过 GTIN 校验。不同净重、直径或包装仍应按实物确认。名称翻译和质感分类由本项目整理。
- 颜色只作近似显示。未确认 AMS 适用性的款式会提示核对。屏幕上颜色相似不代表是同一卷，也不代表适用同一工艺。
- 旧目录中仍被库存、识别记录等引用的规格由本机数据保留。用于个人补充的色卡包不会自动进入公开目录。

## 复核生成结果

在已运行 `npm ci` 的项目目录执行以下命令。把两个上游仓库克隆到独立临时目录。Git 检出固定提交即可，不需要执行上游代码。首次获取快照需要网络。

```sh
set -eu
sources=$(mktemp -d)
git clone --filter=blob:none --no-checkout https://github.com/SimplyPrint/open-filament-database.git "$sources/ofd"
git -C "$sources/ofd" checkout --detach b28446dc7a9995582feebb0ef8720d7ee2725e0c
git clone --filter=blob:none --no-checkout https://github.com/Donkie/SpoolmanDB.git "$sources/spoolman"
git -C "$sources/spoolman" checkout --detach cda62b99cfb0879a21124ab6219365f3e8677879
npm run sync:bambu -- --check
node_modules/.bin/tsx scripts/generate-open-catalog.ts "$sources/ofd" "$sources/spoolman" --check
```

`--check` 会比对现有快照。更新时需要另外核对上游许可、来源提交、数据变化、已有库存引用和检测用例。确认后移除 `--check` 重新生成对应 JSON。`sync:bambu -- --local` 仅读取本机的 Bambu Studio 数据，可能与项目固定版本不同。

原始许可、署名与上游提交链接见[第三方数据说明](../THIRD_PARTY_NOTICES.md)。贡献目录条目时请给出可再分发的来源，不要提交商铺图片、个人采购记录或未核实分发权的资料。
