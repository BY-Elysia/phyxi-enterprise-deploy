# 全站页面视觉统一与证书/网关/表单交互重构

## 目标
- 彻底重构视觉杂乱、控件重复的「网关 → 证书管理」页面，使其与全站宽度对齐、状态清晰、文件上传控件现代化。
- 排查全站所有功能页，消除「可视化卡片/胶囊 + 原生下拉框」功能重复，统一全站标签页、表单、卡片与操作反馈的视觉语言。

## 变更
- `console/web/index.html`、`console/web/ui/features/certificates.js`
  - 重构 `#certificate-editor` 为全宽双卡片布局：顶部「TLS 证书状态」卡片（左侧状态色条、域名徽章、校验状态与可折叠指纹详情、右上角返回网关按钮）+ 下方「证书配置」卡片（三列来源模式卡、精简说明提示框、双列 CSR 表单、双列虚线卡片式 PEM 文件上传区）。
  - 选择文件时同步更新上传卡片 `data-has-file` 绿色高亮反馈，隐藏冗余的右上角关闭叉号与重复下拉框（保留 `#certificate-mode` 的 `.sr-only` 语义控件兼容自动化测试）。
- `console/web/ui/features/models.js`、`console/web/ui/features/record-editor.js`、`console/web/index.html`
  - 消除全站重复筛选/选择控件：模型广场品牌下拉（已有品牌筛选胶囊）、部署新建/编辑的接入方式下拉（已有接入方式卡片）、任务/审计状态下拉（已有顶部状态筛选胶囊）均收拢为 `.sr-only` 语义后备控件，界面只呈现一套清晰交互。
- `console/web/style.css`
  - 统一全站全部标签页（`.page-tabs`、`.ops-tabs`、`#inference-tabs`、`#operation-tabs`、`#reports-tabs`、`#detail-navigation`、`.project-detail #detail-navigation`、`.log-tabs`）为一致的 PhySpace 下划线风格（`#0a1a3a` 选中态 + `#cb4b16` 朱红指示条）。
  - 升级网关总览状态卡与下一步操作卡、全宽对齐 API 项目的请求参数与模型试跑面板、统一日志/任务/审计/服务器软件卡片边框圆角与字号层级，并美化 `<input type="file">::file-selector-button` 样式。

## 验证
- `node --check` 校验 `certificates.js`、`models.js`、`record-editor.js` 通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 本地 Python 环境未安装 Playwright，未直接运行浏览器端自动化脚本；已保留全部既有 DOM ID、表单字段名及 `.sr-only` 后备 `<select>` 以维持 `test-certificate-ui.py`、`test-model-catalog-ui.py` 与 `test-operations-ui.py` 契约。
