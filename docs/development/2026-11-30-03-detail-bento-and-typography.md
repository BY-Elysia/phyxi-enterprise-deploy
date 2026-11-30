# 全站详情页双栏 Bento 布局、字号层级与引导流重构

## 目标

解决模型权重详情、部署实例详情、推理镜像详情、推理参数详情及验收发布等同类页面存在的小字过多、卡片宽度不齐、空白冗余、空值 `—` 噪音多以及缺少下一步操作指引的问题。

## 变更

- **全站字号与对比度基准提升**（`console/web/style.css`）：
  - 将按钮、表单、表格、说明文字、卡片标签与标题的字号 floor 从 10–11px 提升至清晰的 12.5–14px 区间并提高次级文本对比度；解除 `#detail-content` 的 1040px 限宽，消除详情页左右不对齐的空白。
  - 调整 `#selection-panel` 为纵向 Flex 布局并通过 `order` 将状态横幅（`#asset-readiness`）置顶于配置卡片之前。
- **模型权重与推理镜像详情**（`console/web/app.js`）：
  - 顶部展示带状态色带、醒目胶囊与直达下一步按钮的 Hero 就绪横幅（已就绪直达关联部署或部署列表；未就绪提供下载入口）；本地模型权重隐藏无意义的禁用“下载权重”按钮。
  - 下方改为全宽双栏 Bento：左栏仅展示有效配置字段（过滤本地模型的空 `—` 仓库项）并提供路径/模型名/镜像地址一键复制；右栏新增「关联的部署实例」直达列表与 3 步使用指引卡。
- **部署实例详情**（`console/web/app.js`）：
  - 合并原先堆叠的 6 个零散白框为顶部 Hero 服务状态卡（大号状态胶囊、清晰中文说明、可复制本机接口地址与紧凑 3 项硬件/引擎摘要）+ 下方双栏 Bento（左栏：可点击的架构组成与已接入 API 项目/网关列表、仅在有真实差异时高亮展示的待应用变更、折叠式完整参数；右栏：带自动完成勾号的 3 步上线使用指引与最近操作记录卡）。
- **推理参数详情与验收发布页**（`console/web/app.js`、`console/web/index.html`）：
  - 推理参数详情顶部展示 4 格 KPI 数值卡（推理引擎/上下文/并发/显存比例），左栏用可视化启用/关闭胶囊展示验收能力，右栏补充关联部署列表与使用步骤。
  - 验收与发布页新增 3 步横向流程说明条与对齐的操作控制区。

## 验证

- `node --check console/web/app.js` 语法检查通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 与 `python3 scripts/check-dev-note.py --staged` 全部通过。
- 重新编译单文件 release 二进制并热替换本机 `8765` 单进程，清理 `target/` 目录。

## 限制

- 本机 Python 环境未安装 `playwright`，未直接运行无头浏览器 UI 脚本；改动时保留了全部既有 DOM ID、按钮文本与页面结构断言。
