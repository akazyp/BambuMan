# 参与 BambuMan 开发

欢迎改进耗材识别、桌面与手机交互、设备兼容性和文档。请用简体中文或英文描述问题，标清系统、版本、重现步骤和预期结果。安全问题请先阅读 [SECURITY.md](SECURITY.md)。

## 建立开发环境

在 macOS 上准备 Git、Xcode 命令行工具、Node.js 24 和 npm 11。推荐使用 `.nvmrc` 指定的版本。克隆自己的分支或 Fork 后执行以下命令。

```sh
git switch -c fix/inventory-count
npm ci
npm start
```

开发版保存到 `~/Library/Application Support/bambuman-development`。首次启动建议使用「先看示例」。只使用临时数据验证恢复、扣料、删除和后台同步，不要在用户的库存上做回归测试。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 构建并启动开发版，桌面 React 支持热更新。主进程或预加载脚本变更后重启 |
| `npm run build:web` | 更新手机静态站点。变更后结束连接，重新扫码 |
| `npm run check` | ESLint、格式、类型、依赖许可、流程策略和业务回归 |
| `npm test` | 在检查基础上构建桌面和手机资源、Swift OCR，并运行本地冒烟测试 |
| `npm run test:ui` | 使用最近一次构建，运行核心 Electron 场景 |
| `npm run test:ui:all` | 运行完整场景，包括连续扫码、表格、备份、断线与备用预览 |
| `npm run package:mac` | 检查后生成两种架构的 DMG |
| `npm run verify:mac -- --exercise` | 只读挂载两种镜像，核对资源与签名，实际运行与当前架构匹配的安装包 |

测试使用临时用户目录、合成标签和模型、回环网络与模拟打印机。UI 验收需要 macOS 图形会话。请勿把运行结果直接当作某型号、固件或真实打印任务已通过验证的证明。

## 开一个 PR

[如何核对一次改动](docs/verification.md)提供了一个弱网重试的验收示例、按模块选择测试的方法，以及在 GitHub 上核对结果的步骤。

1. 从最新 `main` 建短期分支，尽量让一个改动对应一个用户问题。修复时先写能复现故障的测试，再提交修复。架构分层和需要保持的约束见[架构说明](docs/architecture.md)。
2. 涉及界面时至少核对紧凑桌面和常用手机宽度，覆盖键盘、空状态、错误恢复和确认操作。只上传经过检查的示例截图。变更色卡请注明来源、许可、上游版本及重复处理规则。
3. 执行 `npm run format`、`npm test` 和相关 UI 场景。检查 `git diff --cached`，在暂存后运行 `npm run check:public`。如引入随应用发布的依赖，运行 `node scripts/dependency-notices.mjs` 后核对许可变化。
4. PR 标题建议为 `fix: 修正重复扫码计数`、`feat(库存): 新增余量筛选` 或 `docs: 补充配对说明`。发生不兼容变更时在冒号前加 `!`，正文写清迁移和回退方案。
5. 除了只改文档的 PR，请保留模板里的 `## 预期行为` 和 `## 验证` 两个小节，分别写清用户能观察到的结果、验证步骤和已知限制。也可以使用 `## Expected behavior` 和 `## Verification`。只有勾选框或模板注释时，审查会暂停。
6. 目标分支选 `main`。未准备好合并时保持草稿状态。外部贡献需仓库所有者批准当前提交，推送新提交后需要重新批准。检查通过且符合合并规则时自动 squash 合并。

发布流程在 `release` 分支维护版本和记录。常规改动无需手工修改版本号或标签。详情见[发布说明](docs/releasing.md)。

请遵守[社区行为准则](CODE_OF_CONDUCT.md)。请确保有权以本仓库的 [AGPL-3.0-only 许可](LICENSE) 提交代码，并保留第三方署名。
