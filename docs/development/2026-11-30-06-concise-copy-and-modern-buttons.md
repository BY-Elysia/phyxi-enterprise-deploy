# 全局精简冗余说明与现代按钮视觉系统重塑

## 目标
- 消除全站重复、无意义的说明性文字与重叠提示卡片（包括网关配置页重复状态框、详情页顶部冗长斜杠拼接框、证书页底部冗余说明、模型/镜像/验收/项目页套话）。
- 彻底重构全站按钮配色与样式，替换生硬暗黑方块主按钮，建立现代清爽、层级明确、位置统一的全局按钮体系。

## 变更
- `console/web/app.js`
  - 网关「入口配置与生效说明」页去除重复的纯提示 `next` 卡片，仅在有可执行动作或无 `impact` 时展示；保留唯一清晰的生效说明卡片。
  - 新增 `detailSubtitle` 替换详情页顶部冗长的斜杠拼接摘要，部署/模型/镜像/推理参数页头只保留 1–2 项核心标识。
  - 精简模型权重、推理镜像与部署实例的状态卡文案，移除三段式重复表达「已准备」与套话描述；清空工作区顶部冗余描述。
- `console/web/index.html`、`console/web/ui/features/models.js`、`console/web/ui/features/images.js`、`console/web/ui/features/generation.js`
  - 移除证书提交按钮旁的冗余说明，精简 Let’s Encrypt 说明提示；移除验收页、模型广场、镜像目录的重复副标题与页脚免责长文；精简请求默认值说明。
- `console/web/style.css`
  - 全站主按钮（`.primary`、`.model-choose`、`.detail-hero-action.primary-link`、`.portal-link`、`.docs-tools > a`）统一升级为清爽现代的企业钴蓝 `#2563eb`（悬停 `#1d4ed8`），搭配 `7px` 圆角、`34px` 统一高度与细腻轻阴影。
  - 统一默认白底次按钮、透明幽灵按钮与红字/红底危险按钮的边框、高度、圆角与悬停反馈。
  - 详情页顶部操作栏改为清爽无框工具条，`#selected-info` 收敛为紧凑信息徽章，并通过 `#selected-actions .primary { order: 10 }` 确保主操作始终固定在最右侧，不再夹在次要按钮中间。

## 验证
- `node --check` 校验 `app.js`、`models.js`、`images.js`、`generation.js` 通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 本地 Python 环境未安装 Playwright，未直接运行浏览器端自动化脚本；已核对保留全部网关、证书、详情页与验收页测试所需文案及 DOM 选择器。
