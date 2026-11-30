# 全局应用 Apple 风格同心圆角卡片与轻阴影体系

## 目标
- 消除列表卡片、容器面板、弹窗与监控卡片偏尖锐的 `4px–8px` 直角感，全站引入类似 Apple HIG 的同心圆角层级与轻盈柔光边框。

## 变更
- `console/web/style.css`
  - 外层卡片与面板（`.resource-card`、`.model-card`、`.engine-card`、`.panel`、`.parameter-section`、`.detail-hero`、`.cert-status-card`、`.cert-config-card`、`.gateway-next`、`.project-panel`、`.log-panel`、`.run-list`、`.run-detail`、`.audit-day`、`.engine-chart` 等）统一升级为 `16px` 柔和圆角 + 细腻半透明描边 + 轻盈环境阴影。
  - 弹窗（`dialog`、`#editor`、`#action-confirm`、`.compact-dialog`）采用 `20px` 圆角；嵌套子卡片与选择卡采用 `13px` 同心圆角；按钮、输入框、图标底块统一为 `10px–11px` 圆角；状态徽章与计数标签统一为 `999px` 胶囊圆角。
- `console/web/server-monitor.css`
  - 同步将服务器主机条（`14px`）、实时监控图表卡（`16px`）、磁盘容量卡（`16px`）与 GPU 遥测胶囊（`999px`）纳入同一 Apple 圆角体系，保持原有桌面端固定视口高度不变。

## 验证
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 仅调整圆角半径与边框柔光层次，无交互或布局高度变更。
