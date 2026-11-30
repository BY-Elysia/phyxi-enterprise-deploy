# 将主按钮与激活胶囊配色调整为 Anthropic 暖陶土色

## 目标
- 替换此前偏冷硬的纯黑按钮，采用更温润、与 PhySpace 品牌朱红（`#cb4b16`）及 Anthropic/Claude 视觉体系高度契合的暖陶土色（`#c9603a`）主按钮与浅陶土激活胶囊。

## 变更
- `console/web/style.css`
  - 全站主按钮（`.primary`、`.model-choose`、`.detail-hero-action.primary-link`、`.portal-link`、`.docs-tools > a` 及登录页提交按钮）配色调整为暖陶土 `#c9603a`（悬停 `#b5502d`、按压 `#9d4323`），保留 Anthropic 风格的微抬与按压回弹触感。
  - 状态筛选胶囊（`.ops-kpi-pill[aria-pressed="true"]`）与日志级别选中态（`#log-levels button[aria-pressed="true"]`）调整为柔和浅陶土底色（`#fdf3ef`）配陶土描边与文字（`#9f3e1d`），登录页输入框聚焦光环同步为柔和暖陶土色调。

## 验证
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 仅调整样式配色，无逻辑或接口变更。
