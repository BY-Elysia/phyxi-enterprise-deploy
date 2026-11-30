# 精简路径展示、移除显式流程引导与拆分详情子页面

## 目标
- 不在列表卡片、页头摘要、详情参数及监控视图中暴露冗长的服务器文件系统路径，并缩短 40 位十六进制版本哈希。
- 移除所有显式编号教程/流程引导卡片，通过清晰的信息层级和单一主操作自然引导用户。
- 将原本堆叠过多功能的详情页与验收页拆分为职责单一的子页面，避免单屏信息过载。

## 变更
- `console/web/app.js`
  - 新增 `shortRevision`（缩短长 SHA 哈希为 8 位）与 `modelFormatLabel`（区分远程仓库 / GGUF 权重 / 本地权重）。
  - 模型权重列表卡片与详情摘要不再展示 `model_path`，改为展示「服务模型名 / 来源 / 格式与版本 / 关联部署」；权重详情与下载确认弹窗移除原始服务器路径；部署配置与运行快照过滤原始 `model_path`；发布历史移除 `export_directory`。
  - 删除 `guideStepsCard` 及网关详情 `.gateway-stepper`，改由顶部状态卡片与单一有效操作按钮自然呈现下一步。
  - 扩展 `renderDetailNavigation` 覆盖全部资源详情页并拆分页面职责：
    - 部署实例：`总览`（运行状态、本机接口、待应用变更、关联资源、最近操作条）/ `配置参数`（完整部署参数与运行快照）/ `性能`；
    - 模型权重 & 推理镜像：`总览`（准备状态 + 基础配置）/ `关联部署`；
    - 推理参数：`总览`（核心指标 + 基础参数）/ `vLLM 参数`（仅 vLLM）/ `关联部署`。
  - 验收与发布页拆分为 `执行验收`（`#reports`）与 `发布历史`（`#reports/releases`）两个子页签。
- `console/web/index.html`
  - 移除 `#reports-view` 中的编号步骤条 `.reports-flow-strip`，新增 `#reports-tabs` 子页签导航。
- `console/web/server-monitor.js`
  - 磁盘容量卡片移除 `m.disk_path` 原始路径文本展示。
- `console/web/style.css`
  - 清理 `.detail-guide-*`、`.gateway-stepper*`、`.reports-flow-strip*` 样式。
  - 隐藏部署详情页头中当前状态下不可用的生命周期禁用按钮（`[data-instance-action]:disabled`），让当前可执行的主动作成为自然焦点。
  - 将模型权重页的 `#storage-open` 右对齐为次要工具按钮，避免与「模型广场 / 已添加」混淆为第三个视图页签。

## 验证
- `node --check console/web/app.js console/web/server-monitor.js` 通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace` 全部通过。
- `python3 scripts/smoke-console.py` 与 `python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 本地 Python 环境未安装 Playwright，未直接运行浏览器端 UI 自动化测试脚本；已逐条核对保留 `#selection-panel`、`#storage-open`、`#acceptance-target`、`#publish-release`、`#run-verification` 及 `#gateway-workflow .primary` 等既有选择器与文案契约。
