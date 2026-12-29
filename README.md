# BambuMan

**在 Mac 上管理 3D 打印耗材，按卷记录余量，按颜色找料。** 用手机扫标签入库，核对每个 AMS 槽位，再用手头的耗材给多色模型试配色。基础库存功能离线可用，无需账号或打印机。

[![构建与测试](https://github.com/akazyp/BambuMan/actions/workflows/verify.yml/badge.svg)](https://github.com/akazyp/BambuMan/actions/workflows/verify.yml)
[![最新版本](https://img.shields.io/github/v/release/akazyp/BambuMan?label=macOS)](https://github.com/akazyp/BambuMan/releases/latest)
[![许可](https://img.shields.io/badge/license-AGPL--3.0--only-336b50)](LICENSE)

[下载安装包](https://github.com/akazyp/BambuMan/releases/latest) · [历次更新](https://github.com/akazyp/BambuMan/blob/release/CHANGELOG.md) · [使用指南](docs/guide.md) · [English](docs/english.md) · [参与开发](CONTRIBUTING.md)

![库存流转视图，选中一卷剩余 260 克的樱花粉，底部显示全部在库颜色](docs/screenshots/flow.png)

## 第一次使用

1. 打开 **库存**，选择「先看示例」即可试用。录入实物后自动隐藏示例。顶部「清掉示例」只清理演示卷，可随即撤销。
2. 到 **收纳** 建防潮箱位置，在 **品牌** 查找颜色。点「带料盘」或「补充装」入库。按 `⌘K` 可以直接搜索色号。没有合适的款式时，可创建自定义颜色。
3. 点左下角 **手机**，在同一可信局域网扫码。「入库」会改变库存，「查库存」只查询余量和位置。识别不确定时先核对标签，结束后点「结束连接」让二维码失效。
4. 有兼容设备时，再到 **打印机** 配对。登记料卷所在的槽位或外挂料架。遇到标签冲突、中途换卷或用量不明，到 **记录** 核对实物和重量。

## 盘点、配色与打印

| 想做什么 | 打开哪里 | 使用提示 |
| --- | --- | --- |
| 看看有哪些颜色 | 库存 → 色墙 | 同款合计展示，点进去可查看每一卷 |
| 整理一箱耗材 | 库存 → 列表 | 按材质、位置、状态筛选。可以批量移动离机料卷，导出 CSV |
| 找一个相近的替代色 | 配色 | 打开 `.3mf` 或参考图，优先按材质与线径匹配，检查合计缺料和换卷提示 |
| 核实打印耗材 | 记录 | 自动扣料使用任务开始时的绑定。缺少可靠映射时保留待核对记录 |
| 换机或恢复 | 设置 → 备份与恢复 | 先导出当前库存。恢复会显示变更预览，确认后才替换数据 |

<p>
  <a href="docs/screenshots/wall.png"><img src="docs/screenshots/wall.png" width="49%" alt="库存色墙，按颜色展示料卷、材质、色号和余量"></a>
  <a href="docs/screenshots/list.png"><img src="docs/screenshots/list.png" width="49%" alt="逐卷盘点列表，按剩余重量升序排列并标出低余量"></a>
</p>

**配色示例**　同一款耗材被分配到多个槽位时，应用会把需求合在一起计算。导出前会检查主模型和关系文件，另存后回读核对颜色，原模型保留。缺少主模型的工程只能参考已有配色。打印前请在切片软件里重新核对材料、温度、映射和预览，再重新切片。

![测试立方体与三个耗材槽位的匹配结果](docs/screenshots/palette.png)

## 安装和兼容性

目标系统为 **macOS 13 或更高版本**。在「关于本机」查看芯片。Apple 芯片选 `arm64.dmg`，Intel 处理器选 `x64.dmg`。在同一个 [Release](https://github.com/akazyp/BambuMan/releases) 中下载对应 DMG 和 `SHA256SUMS`。

在下载目录运行 `shasum -a 256 BambuMan-*.dmg`，将输出与校验文件内同名文件的整行结果比对。确认来源与校验值后，打开镜像并将 BambuMan 拖入「应用程序」。更新前请先导出备份并退出旧版。

> 公开构建使用本地临时签名，未通过 Apple Developer ID 签名和公证。macOS 可能拦截打开。校验值只能帮助发现文件差异。如果系统阻止运行，请保留系统安全保护，选择下方的源码构建方式。

- **手机**使用浏览器访问 Mac 上的 HTTPS 服务。实时取景需要浏览器支持相机和安全上下文。也可选图、手动录入，或用电脑识别照片。
- **打印机**需要局域网访问能力、完整序列号、访问码及本机 Bambu Studio 提供的信任证书。设备、固件和切片文件提供的数据会影响同步及扣料。暂不提供云端连接和发送打印任务。
- **色卡**内置 10 个品牌条目，其中 8 个带有共 2,260 款色卡。屏幕颜色、适配标记和设备余量仅供参考，具体请核对实物。[查看来源和范围](docs/catalog.md)

## 数据保存在何处

正式版使用 `~/Library/Application Support/bambuman`，开发版使用 `~/Library/Application Support/bambuman-development`。每天首次修改已有库存前自动保留快照，最近 14 份按日轮换。请另外保管异地备份。

打印机访问码通过 macOS 提供的安全存储能力保护，导出备份不含访问码。库存、标签记录、序列号和局域网地址仍可能出现在数据文件或备份中。请勿公开备份、连接链接、二维码或未经处理的日志。[安全与隐私](SECURITY.md)

## 从源码运行

需要 macOS、Xcode 命令行工具、Git、Node.js 24（具体版本见 [`.nvmrc`](.nvmrc)）和 npm 11。复现某个发布版本时，请在安装依赖前检出对应的 `vX.Y.Z` 标签。

```sh
git clone https://github.com/akazyp/BambuMan.git
cd BambuMan
npm ci
npm start
```

`npm start` 构建并打开独立的开发版。`npm test` 运行静态检查、自动化策略测试、业务回归、构建和冒烟测试。完整桌面与手机场景使用 `npm run test:ui:all`，需要已登录的图形桌面会话。

[开发指南](CONTRIBUTING.md) · [架构与数据流](docs/architecture.md) · [合并及发布流程](docs/releasing.md) · [提交问题](https://github.com/akazyp/BambuMan/issues/new/choose)

## 许可

BambuMan 按 [GNU AGPL v3.0 only](LICENSE) 提供。上游色卡、框架与依赖保留各自的许可和声明，详见[第三方说明](THIRD_PARTY_NOTICES.md)。这是独立的社区项目，与拓竹及各耗材品牌无隶属关系。
