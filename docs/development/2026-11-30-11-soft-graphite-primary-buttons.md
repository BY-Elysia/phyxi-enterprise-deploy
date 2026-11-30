# 将主按钮调整为柔和浅炭灰黑（石墨灰）

## 目标
- 回归高级中性的黑色系主按钮，但避免纯黑过沉过硬的视觉压迫感，采用柔和的浅炭灰黑（`#3a3a38`）兼顾质感与轻盈度。

## 变更
- `console/web/style.css`
  - 全站主按钮（`.primary`、`.model-choose`、`.detail-hero-action.primary-link`、`.portal-link`、`.docs-tools > a` 及登录页提交按钮）调整为柔和石墨灰黑 `#3a3a38`（悬停 `#2b2b29` + 微抬阴影，按压 `#21211f` + 轻回弹），搭配暖白字色 `#fbfbf9`。
  - 筛选胶囊选中态、日志级别选中态与登录输入框聚焦态同步调整为柔和石墨灰黑 `#3a3a38`。

## 验证
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 仅调整按钮与选中态的柔和石墨灰黑配色，无逻辑或接口变更。
