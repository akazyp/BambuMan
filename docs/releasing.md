# 开发、审查与发布

日常开发都从 `main` 拉短期分支，完成后开 PR 回到 `main`。`release` 保存每次公开构建使用的源码、版本号和累计更新说明。用户应按 [GitHub Releases](https://github.com/akazyp/BambuMan/releases) 选择安装包和对应源码。

```mermaid
flowchart LR
  PR["PR 到 main"] --> Tests["只读检查与测试"]
  PR --> Policy["检查草稿、暂停和审批"]
  Tests --> Gate{"两道检查均通过"}
  Policy --> Gate
  Gate -->|否| Wait["保留 PR 并显示原因"]
  Gate -->|是| Merge["按提交 SHA 合并"]
  Merge --> Plan{"有应用变化"}
  Plan -->|否| Stop["保留文档和测试更新"]
  Plan -->|是| Build["构建并验证两个 DMG"]
  Build --> Tag["release 与版本标签"]
  Tag --> Draft["上传草稿并核对摘要"]
  Draft --> Public["发布并链接准确源码"]
```

## 合并条件

- [Verify](../.github/workflows/verify.yml) 检查仓库公开文件范围、依赖审计、格式、类型、许可、工作流和代码规则。Gitleaks 独立扫描待提交的文件，检查可能泄露的凭据。CodeQL 对 JavaScript 与 TypeScript 运行扩展安全查询。分析失败、报告缺失、错误级别或安全严重性 ≥ 7 的发现都会阻止通过。其他发现可在日志查看。
- 两台 macOS 运行器分别使用 Apple 芯片和 Intel，构建桌面、手机与原生 OCR，运行回归、冒烟及核心 UI 场景。Apple 芯片运行器额外执行完整 UI 场景。前置任务均通过才会得到 `Quality gate`。
- [Review signal](../.github/workflows/review-signal.yml) 监听 PR、草稿状态、标签和审查变化。该任务不检出代码，不申请仓库写权限，仅发出状态变化通知。保留 GitHub 对公开仓库的默认事件限制。
- [Integrate](../.github/workflows/integrate.yml) 在 Verify 或 Review signal 完成后从主分支读取策略，重新查询 GitHub 的 PR、审核和 Verify 结果，写入 `Maintainer review`。仓库所有者从本仓库发起的非草稿 PR 可在全部检查通过后自动合并。其他来源需要仓库所有者批准最新提交。推送新提交会使旧批准失效。
- 草稿、`hold` 或 `do not merge` 标签，以及维护者尚未撤销的变更请求都会暂停合并。处理冲突和未解决的讨论后，如无新事件触发，可在 Actions 中手动运行 Integrate 重新核对。
- 合并采用 squash，最后一次检查针对 PR 当前提交。过期的测试、同名分支或其他工作流的结果不能替代该提交的检查。
- 除纯文档外，PR 描述需分别写清预期行为和验证方法。空模板、只有勾选项或改动清单不完整时暂停合并。Integrate 的任务摘要列出受影响模块、相关测试和每个文件的首处修改位置。描述只供审查，工作流不执行其中的命令。
- 合并任务只使用 GitHub 提供的元数据，不检出或执行 PR 代码。仓库没有配置付费大模型审查。维护者仍需判断外部改动是否符合项目目标。

## 仓库设置

上游仓库使用 squash 合并。保护 `main` 时要求通过 PR 提交，要求分支与主线同步、解决所有讨论，并将 `Static review and tests`、`Quality gate` 与 `Maintainer review` 设为必需检查。规则同样适用于管理员。保留单人维护者可提交自己的 PR，外部贡献的批准条件由策略检查。禁止强推和删除主线。

`release` 允许发布作业做快进更新，禁止强推和删除。任何人都不应手工移动已发布的 `vX.Y.Z` 标签。分支规则由 GitHub 管理，Fork 不会继承上游设置。Fork 如要自行发布，须复核上游仓库限制、源代码链接、应用标识、许可和仓库权限。

保护主线后，先用文档 PR 验证失败拦截和放行。只有在 Actions 仓库变量 `RELEASE_ENABLED` 设为 `true` 且 `main` 受保护时才允许构建并发布。首次可在 `main` 手动运行 Release，后续由合并流程触发。移除变量可暂停新发布。

## 版本和更新日志

1. 首次版本来自 `package.json` 与锁文件。发布成功后，`release-manifest.json` 记录版本和对应的 `main` 提交。`main` 保留开发基线，最新版本从 [release 分支](https://github.com/akazyp/BambuMan/tree/release) 或发布标签读取。
2. 只改文档、CI 或测试时无需重新发布。程序、依赖、打包资源、构建脚本或分发许可变更会生成新版本。一次发布涵盖多个合并时采用最高增量。
3. PR 标题以 `feat:` 或 `feat(模块):` 开头时升级次版本。`fix!:`、`feat(模块)!:` 等升级主版本。其他需要发布的改动默认升级修订版本。破坏性变更请在标题明确标注。
4. [Release](../.github/workflows/release.yml) 在主线校验成功或受信任合并后启动。使用 GitHub 内置令牌合并时显式触发发布检查。构建任务不写仓库，运行完整测试和 UI 场景。两个 DMG 在只读挂载后核验签名、架构、版本、最低系统、资源和许可证，并分别在匹配的运行器启动验收。
5. 只有发布作业可写入版本。它核对候选提交和文件校验值，再原子推送 `release` 与同名标签，创建草稿、上传两个 DMG 和 `SHA256SUMS`。GitHub 端文件摘要与本地一致、标签仍指向预期提交后才公开。

## 暂停、重试与回退

- 未合并时可转为草稿或添加暂停标签。测试失败请先定位原因，修复后推送到原分支。
- 发布流程失败时先核对当前 `main`、`release`、标签和草稿状态。若只是网络或运行器中断，可重跑失败作业。合并已完成但发布未触发时，可以在 `main` 手动运行 Release。不要用强推重建同名标签。
- 如果主线在构建中发生变化，旧候选会在发布检查时退出，由新提交重新规划。若标签已写入而草稿未公开，优先在相同源码上恢复发布。维护者创建的同名草稿、未知附件或不一致的标签需要单独核查。
- 已发布版本有问题时，保留原始记录。从主线新建修复或回退 PR，通过同样的验证后发布更高版本。库存结构发生变化时，先保留原始数据与可恢复备份，再选择兼容版本。
