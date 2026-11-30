# 全站功能页前端设计与交互逻辑重构

## 目标

参考同类成熟产品与开源项目（Hugging Face Hub、GPUStack、Cloudflare/Vercel Domains、Stripe API Docs、OpenAI Platform Playground），在保留 PhySpace 浅色品牌风格与既有路由/接口契约的基础上，系统升级模型广场、推理镜像、部署实例、配置抽屉、网关与证书管理、API 项目、请求参数调优、模型试跑与验收发布等非运维功能页面。

## 变更

- **模型广场与推理镜像目录**（`console/web/ui/features/models.js`、`images.js`）：
  - 模型广场新增带实时计数的品牌快筛芯片条（与品牌下拉框双向同步）、多维排序（默认推荐/参数量升降序/权重体积）、一键重置筛选、显存档位参考提示以及已添加状态徽章。
  - 推理镜像卡片补充引擎核心特性标签、架构徽章、已添加状态标记及一键复制固定镜像摘要按钮。
- **部署实例、配置编辑器与验收报告**（`console/web/ui/catalog.js`、`record-editor.js`、`runtime-options.js`、`app.js`）：
  - 运行中/启动中/异常的部署卡片增加语义状态侧边色条；部署详情新增 3 节点依赖链路条（模型权重 → 推理配置 → 服务监听），可直接跳转关联资源；待应用变更表新增旧值/新值 Diff 徽章。
  - 新建/编辑部署表单新增三选一接入方式可视化卡片（与原生 `<select name="mode">` 双向同步）；GPU 选择项升级为带显存占用进度条与可用 GiB 提示的卡片；vLLM 选项摘要新增已自定义项数角标。
  - 验收与发布页新增用例通过率进度条、语义通过/未通过徽章与结构化发布历史摘要。
- **网关引导流与证书管理**（`console/web/app.js`、`certificates.js`、`index.html`）：
  - 网关详情新增 4 步上线进度条（配置证书 → 模型就绪 → 准备网关服务 → 启动并生效）及按健康态着色的状态卡片。
  - 证书管理新增三选一证书来源可视化卡片（与 `#certificate-mode` 双向同步）及校验状态横幅。
- **API 项目、接口文档、参数调优与模型试跑**（`console/web/ui/features/workspace.js`、`api-guide.js`、`generation.js`、`app.js`）：
  - 项目总览补充直达接口文档与模型试跑的快捷入口，复制地址支持自动恢复；团队/成员与密钥表改用语义状态胶囊。
  - 接口文档采用深色代码预览面板（保留语言切换标签与自动恢复的复制反馈）、能力状态胶囊及结构化错误码表。
  - 请求默认值页新增 3 套场景预设（精准代码/均衡对话/创意发散）以及与数值输入双向联动的原生范围滑块。
  - 模型试跑升级为对话气泡视图，提供快捷试跑示例芯片、耗时与 Token 用量展示、回复复制按钮，并实现兼容中文输入法（含 Safari `keyCode === 229` 降级）的 `Enter` 发送 / `Shift+Enter` 换行。
- **表单样式与交互规范**（`console/web/style.css`）：
  - 统一使用 `accent-color`（附带 `@supports not` 降级）和 `:user-invalid` / `:user-valid` 延迟校验反馈，避免表单打开或输入中途出现过早报错。

## 验证

- 使用 `node --check` 校验全部 10 个改动 ES 模块语法通过。
- 运行 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`cargo build --release --workspace --locked`、`python3 scripts/smoke-console.py` 与 `python3 scripts/test-api-contract.py`。
- 验证 `python3 scripts/check-dev-note.py --staged` 通过，并热替换本机 `8765` 单进程二进制核对线上资源加载。

## 限制

- 本机 Python 环境未安装 `playwright`，尚未直接执行无头浏览器 UI 回归脚本，改动时已逐项核对 `test-model-catalog-ui.py`、`test-image-catalog-ui.py`、`test-certificate-ui.py`、`test-vllm-ui.py` 与 `test-operations-ui.py` 的全部选择器、按钮文本与交互契约。
