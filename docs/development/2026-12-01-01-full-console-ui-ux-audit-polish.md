# 全站页面视觉与交互全面体检与优化

## 目标
- 逐页真实浏览与交互体验 PhySpace 控制台全部页面（登录页、部署实例、模型广场/权重、推理镜像、推理参数、网关与证书、API 项目、服务器监控、运行日志、执行任务/审计、模型服务监控/请求用量、验收与发布及各类弹窗），集中解决发现的布局裁切、视觉冲突与交互冗余问题。

## 变更
- **全局导航与视觉统一（`console/web/style.css`、`console/web/app.js`）**
  - 优化侧边栏纵向节奏与滚动能力，解决 1280×766 笔记本视口下底部「验收与发布」导航项被页脚截断的问题；将「模型 API 接入」侧栏图标同步为终端窗口图标（`>_`），与项目卡片保持一致。
  - 消除所有圆角卡片与按钮上残留的单边粗边框弯折（侧栏激活态、筛选胶囊、模式选择卡、资源就绪卡、证书状态卡、网关状态卡、选中任务项等），改为均匀圆角边框与柔和状态底色。
  - 统一全站输入框/按钮聚焦态为柔和石墨灰光晕，并消除登录页浏览器自动填充时的浅蓝底色；顶栏服务状态徽章统一为圆角胶囊形态；修正「返回 API 项目列表」空格排版。
- **请求与用量表格裁切修复（`console/web/style.css`、`console/web/ui/features/usage-analytics.js`、`console/web/ui/features/workspace.js`）**
  - 修复「用量明细」可排序表头按钮 `padding: 0` 导致的列标题紧贴问题，将 `.sort-btn` 排除在默认描边按钮外并设置清晰内边距与右对齐数值列。
  - 调整「输入长度分布」诊断网格比例与紧凑表头，彻底消除表格左右裁切。
  - 将「使用者汇总」切换为紧凑表格并格式化「最近使用」时间为简洁 `MM/DD HH:mm`（悬浮提示保留完整时间），确保 9 列完整展示不被裁切。
- **精简冗余交互与长列表优化（`console/web/ui/features/audit.js`、`console/web/ui/features/models.js`、`console/web/ui/features/logs.js`、`console/web/ui/features/record-editor.js`、`console/web/app.js`）**
  - 「管理员审计」新增分页加载（默认展示最近 25 条，支持「加载更多」），避免 200 条记录拉长页面至上万像素。
  - 模型广场移除与顶部标签页重复的二级标题，将品牌筛选胶囊与右侧操作按钮合并为单行工具栏；模型/镜像详情页移除与顶部工具栏重复的主下载按钮。
  - 验收报告卡片移除空荡的「验收对象」小节标题，改为紧凑三栏元信息条；模型日志空状态下的「查看最近启动任务」改为明确可点击按钮；GPU 监控空状态改为标准居中卡片；工作区总览模型状态改为胶囊徽章；部署弹窗未检测到 NVIDIA GPU 时隐藏底层 `os error 2` 报错，改为清晰中文提示。

## 验证
- `node --check` 检查全部改动 JS 模块语法通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。
- 在真实浏览器（Chromium）中重新复查所有优化页面截图确认无裁切、无错位。

## 限制
- 仅优化前端视觉呈现与交互体验，保留所有既有 DOM ID、接口契约与自动化测试钩子。
