# 修复标题按钮方框问题并引入官方品牌与功能图标体系

## 目标
- 修复列表卡片标题（`.record-name`）、链接按钮（`.link-button`）和次要文本按钮因通用按钮规则选择器权重过高而被套上方框的问题。
- 在模型列表、部署实例、推理镜像、推理参数、网关、API 项目、模式选择卡及核心操作按钮中引入官方品牌 Logo 与行业通用语义小图标，提升整体视觉辨识度。

## 变更
- `console/web/ui/icons.js`、`console/src/web_assets.rs`
  - 新增离线可用的图标与品牌识别模块 `ui/icons.js` 并注册为内嵌静态模块。
  - 模型权重、部署实例与 API 项目自动匹配官方品牌 Logo（Qwen `/brands/qwen.webp`、GLM `/brands/glm.webp`、DeepSeek `/brands/deepseek.webp`）及常见开源模型/引擎矢量标志（SmolLM、Llama、Mistral、Gemma、vLLM、SGLang、LMDeploy、llama.cpp/CPU、Docker、TLS 网关盾牌、API 代码标志）。
  - 提供统一的 15px 语义操作图标（启动、停止、重新部署、下载、编辑、日志终端、检查校验、容器、接入插头等）。
- `console/web/ui/catalog.js`、`console/web/app.js`、`console/web/ui/features/images.js`、`console/web/ui/features/record-editor.js`、`console/web/index.html`
  - 全站资源卡片接入官方品牌/引擎图标；部署详情「实例组成与关联资源」各行展示对应品牌与组件图标；镜像目录卡片标题旁增加对应推理引擎标志。
  - 证书来源模式卡与部署接入方式模式卡增加带柔色底块的语义小图标；详情页顶部核心操作按钮增加 `aria-hidden="true"` 小图标（不改变按钮无障碍名称）。
- `console/web/style.css`
  - 将通用默认按钮样式改用 `button:where(:not(...))` 降至最低权重（`0,0,1`），彻底避免覆盖 `.primary`、`.quiet`、`.danger`、`.link-button`、`.record-name`、`.request-route` 等语义按钮样式。
  - 显式确保 `.record-name`、`.link-button`、`.request-route` 无边框无背景，悬停仅呈现清爽蓝色下划线。

## 验证
- `node --check` 校验 `icons.js`、`catalog.js`、`images.js`、`record-editor.js`、`app.js` 全部通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 本地 Python 环境未安装 Playwright，未直接运行浏览器端自动化脚本；所有图标元素均标注 `aria-hidden="true"`，确保不影响既有 `get_by_role('button', exact=True)` 契约。
