# BambuMan 第三方数据说明

BambuMan 是独立的开源项目，与拓竹科技、各耗材品牌和数据项目均无隶属关系。商标和产品名称用于识别兼容设备或耗材。目录中的色值、净重和适配信息仅供比对。不同批次可能有差异，请以实际标签和制造商说明为准。

## 目录来源

| 数据源 | 许可与署名 | 在 BambuMan 中的处理 |
| --- | --- | --- |
| [Bambu Studio](https://github.com/bambulab/BambuStudio/tree/9d78c04efd9d0bb9354c1b7ee547a291c5d9f50e) | Bambu Lab 及贡献者，[GNU AGPL v3](LICENSE) | 从 filaments_color_codes.json 提取色号、材料、名称及色值，统一格式后配合本项目的分类与匹配规则使用 |
| [Open Filament Database](https://github.com/SimplyPrint/open-filament-database/tree/b28446dc7a9995582feebb0ef8720d7ee2725e0c) | [MIT 许可及完整署名](licenses/OpenFilamentDatabase.txt) | 选取部分品牌的结构化耗材记录，规范名称、颜色及规格，关联可核对的标签编号 |
| [SpoolmanDB](https://github.com/Donkie/SpoolmanDB/tree/cda62b99cfb0879a21124ab6219365f3e8677879) | [MIT 许可及完整署名](licenses/SpoolmanDB.txt) | 补充选定品牌及系列，合并重复规格 |

项目不分发商铺图片、产品照片、设备证书、打印机访问码或个人库存。上游对原数据的许可和声明继续有效。生成规则及复核方法见[色卡目录说明](https://github.com/akazyp/BambuMan/blob/main/docs/catalog.md)。

## 程序、框架与依赖

- BambuMan 源码按 [GNU Affero General Public License v3.0 only](LICENSE) 提供。对应版本的源代码可在 [GitHub Releases](https://github.com/akazyp/BambuMan/releases) 中按应用版本号查阅，构建脚本随源码一并提供。
- React、Three.js、Lucide、Tailwind CSS、QRCode、ws、Zod、sax、yauzl、yazl 等随程序分发的依赖及其许可原文见 [npm 依赖声明](licenses/npm.txt)。
- Electron 和 Chromium 的发行版声明随 macOS 应用放在 `Contents/Resources/`。其他许可文件与本说明一同放在 `Contents/Resources/app.asar.unpacked/`。
- Apple Vision、钥匙串和系统网络服务由 macOS 提供。打印机证书链通过本机安装的 Bambu Studio 读取。

请勿将个人导入的数据包、备份或相机照片当作本项目的公共数据发布。
