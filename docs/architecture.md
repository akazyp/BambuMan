# 架构与数据流

桌面和手机共享耗材类型、目录规则、设备槽位与输入约束。库存只有一份权威状态，归 Mac 上的库存服务管理。所有涉及文件、网络、凭据和原生 OCR 的操作都在渲染进程之外完成。

```mermaid
flowchart TD
  Desktop["桌面 React"] -->|受限 IPC| Main["Electron 主进程"]
  Phone["手机浏览器"] -->|HTTPS 与 WSS| Server["局域网服务"]
  Server --> Session["扫码会话与回执"]
  Main --> Session
  Session -->|识别| OCR["Swift / Vision"]
  Session --> DB["InventoryDB"]
  Main --> DB
  Main --> Models["3MF 工作线程"]
  Devices["局域网打印机"] -->|MQTT 与 FTPS| Fleet["多机连接与任务跟踪"]
  Fleet --> DB
  DB --> Store["跨进程锁与原子写入"]
  Store --> Data["用户 JSON 与本地快照"]
```

## 模块边界

| 关注点 | 入口与关键模块 | 必须保持的行为 |
| --- | --- | --- |
| 桌面、手机 | `src/desktop/App.tsx`、`src/mobile/MobileApp.tsx`、`src/shared` | 各自管理导航和视图状态，复用同一套类型、精确编号和线径判断 |
| 本机能力 | `electron/main.ts`、`preload.ts`、`settingsInput.ts`、`inventoryInput.ts` | 校验消息发送者、可写字段与文件选择。凭据留在主进程，渲染端只能请求已定义的操作 |
| 库存与恢复 | `db.ts`、`inventoryCodec.ts`、`inventoryStore.ts`、`restore.ts`、`spoolUndo.ts` | 当前快照、磁盘内容、已提交回执必须一致。恢复前校验与预览，旧版本的修改不能覆盖新值 |
| 手机服务 | `companionServer.ts`、`phoneSession.ts`、`mobileAssets.ts`、`mobileCatalog.ts` | 只提供手机入口可达的静态资源。鉴权后按需返回目录、余量和位置 |
| 识别与入库 | `scanSession.ts`、`scanLedger.ts`、`labelStock.ts`、`labelParser.ts`、`native/ocr.swift` | 帧、草稿、确认和入库分离。主动再加与网络重发使用不同语义 |
| 打印与待核对 | `printerFleet.ts`、`printerTls.ts`、`printerVault.ts`、`bambuMqtt.ts`、`printBindings.ts`、`sliceWeights.ts`、`printAccounting.ts` | 完整序列号识别设备，绑定版本识别一段装载过程。先计算整次扣料，再一次提交 |
| 模型与配色 | `modelJobs.ts`、`modelArchive.ts`、`threemf.ts`、`src/shared/palettePlan.ts` | 工作线程读取、处理和回读。源槽位索引不可变，先按规格合计需求，再提示缺料 |
| 后台同步 | `syncManager.ts`、`syncDaemon.ts`、`syncStandalone.ts` | 交接前先暂停写入，按每次交接的唯一标识确认接管，避免重复后台写入 |

没有目录前缀的 TypeScript 文件位于 `electron/`。

## 写入与并发

1. 操作以料卷 ID 和最近修改时间定位当前版本。批量操作先检查所有引用，涉及已占用槽位时核对原卷。撤销凭条在主进程创建，关联具体变更，过期或涉及料卷有后续变更时拒绝覆盖。
2. `InventoryDB` 协调同步事务。入库、标签记忆、操作记录与回执在同一次落盘中提交。写入失败时重建已持久化状态，提交前不发送成功回执。
3. SQLite 提供跨进程排他锁。库存仍存储在 `user-data.json`。锁内比较上一次读取的文件内容，检测到其他写入时先重载并要求复核。写入临时文件并刷盘，再同目录改名。
4. 主文件损坏时保留损坏副本，查找可读取的备份。恢复导入校验格式、外键、重复 ID、设备与位置的关系。预览后有其他提交时需重新预览。恢复后用新的扫码会话，重新建立设备跟踪。
5. 相同扫码操作在本地最多保留 2,000 条回执。每台打印机最近 2,000 条任务键用于去重，最近 50 次扣料保留完整明细。历史回执有容量上限，不能据此恢复整个库存。

## 连接和记账

手机开启时签发临时会话。网址片段在页面内读取并清理，接口使用授权头，WSS 连接通过首帧认证。连接中断立即停止写操作。恢复连接后核对模式版本，过期的请求和确认页不能沿用。手机服务既不开放开发服务器，也不向手机发送打印机访问码。

打印机地址用于连接，设备身份以完整序列号为准。任务开始后保留供料绑定。即使把原卷取下再放回，也视为新绑定。打印结束时核对任务标识、盘号、映射和所有受影响的卷。可信 RFID 余量和切片估计分开处理。任何必要信息缺失时，保留原库存并显示待核对项。

## 资源和兼容性边界

- 库存和备份以本机单用户为目标。并发保护支持前后台交接，不支持多台 Mac 同时编辑同一云盘文件。导入大小上限为 64 MiB。
- 3MF 压缩文件上限为 256 MiB，最多 8,192 个条目，单项最多 256 MiB，解压合计最多 768 MiB。取消后清理临时结果。模型过大时建议按打印盘拆分。预览有几何复杂度上限。
- 配色导出只改受支持的颜色字段。导出前确认原模型和目标文件的状态。检查副本通过后才移动到用户选择的目标路径。
- Apple Vision 和打包脚本需要 macOS。模拟 MQTT、FTPS、相机和故障测试与真实硬件验收分别记录。
