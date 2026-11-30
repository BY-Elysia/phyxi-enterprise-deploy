# 修复服务概览条与嵌套容器的边框/阴影错位

## 目标
- 修复部署列表顶部「模型服务」概览条（`.service-summary`）因缺少背景与内边距导致的文字与圆角底框错位问题，并同步修正 `.run-browser`、透明 `#selection-panel` 及嵌套无框 `.parameter-section` 的圆角/阴影归属。

## 变更
- `console/web/style.css`
  - 为 `.service-summary` 补全白色卡片背景、完整柔和描边与均衡内边距（`padding: 14px 20px; border-radius: 14px`），并将 `.service-status` 与状态圆点升级为柔和胶囊样式。
  - 将任务页的 `16px` 圆角与裁剪归属到外层 `.run-browser`（而非内部左右栏 `.run-list` / `.run-detail`），为 `.audit-day` 增加 `overflow: hidden` 避免标题背景溢出圆角。
  - 显式清除透明外层容器 `.deployment-detail #selection-panel` 及嵌套无框 `.parameter-section` 上的卡片边框与阴影。

## 验证
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 仅修复样式层容器边框、内边距与阴影归属，无功能或结构变更。
