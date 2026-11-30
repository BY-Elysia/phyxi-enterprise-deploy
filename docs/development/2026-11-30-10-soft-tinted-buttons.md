# 将主按钮与危险按钮调整为轻盈浅陶土/浅玫瑰配色

## 目标
- 减轻深实色按钮的视觉压迫感，改用淡雅通透的浅陶土底色与柔和描边，使全站按钮更轻盈克制且清晰可辨。

## 变更
- `console/web/style.css`
  - 全站主按钮（`.primary`、`.model-choose`、`.detail-hero-action.primary-link`、`.portal-link`、`.docs-tools > a` 及登录按钮）调整为淡暖陶土底色 `#faeae3` + 柔和描边 `#e6c2b3` + 清晰深陶土文字 `#9a3b1b`（悬停 `#f4dcd2`，按压 `#eccbc0`）。
  - 破坏性确认按钮（`.danger-solid`）同步轻量化为浅玫瑰底色 `#fce8e8` + `#efb8b8` 描边 + `#b42318` 文字。

## 验证
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 仅调整按钮浅色配色方案，无功能或结构变更。
