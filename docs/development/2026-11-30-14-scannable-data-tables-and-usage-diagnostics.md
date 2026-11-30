# 重构用量诊断分布与全局数据表格可读性

## 目标
- 解决「请求与用量」中数据表格行高过大（`27px`）、列宽强制均分导致团队/成员名称断词换行、数字未右对齐、最后一列误染蓝色以及「输入长度 / 失败原因」单行表铺满整屏不易阅读的问题。

## 变更
- `console/web/ui/features/usage-analytics.js`
  - 将「输入长度与失败原因」改为左右双栏布局（`.usage-diag-grid`）：左侧「输入长度分布」紧凑数据表，右侧「失败原因分布」可视化比例条与红底计数胶囊，消除整屏大面积留白。
- `console/web/ui/features/workspace.js`
  - 增强 `table()` 支持数字列右对齐（`numericCols`）与紧凑明细模式（`compact`）。
  - 「使用者汇总」与「请求明细」中为成功率、HTTP 状态码引入绿/黄/红语义状态胶囊（`.rate-pill`），千分位格式化数字，缺失数据改用简洁灰显 `—` 替代重复的「暂无数据」。
- `console/web/style.css`
  - 全局重构 `.parameter-table`：改为 `table-layout: auto` 按内容自适应列宽、紧凑行高（`padding: 11px 14px`）、圆角边框容器（`12px`）、等宽数字右对齐（`tabular-nums`），并移除最后一列误导性的蓝色文字。
  - 提升 `.usage-diagnostics` 与 `.usage-logs` 折叠标题层级（`15px` 加粗 + 展开分隔线）。

## 验证
- `node --check console/web/ui/features/usage-analytics.js console/web/ui/features/workspace.js` 通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 本地 Python 环境未安装 Playwright，未直接运行浏览器端自动化脚本；保留了 `.usage-diagnostics`、`0–1,023`、`使用者汇总` 标题及 `.usage-logs table` 结构契约。
