# 前端交互与运维图表重构

## 目标

在保留 PhySpace 浅色品牌视觉体系与现有路由、接口契约的前提下，重构控制台前端交互、运维监控图表、推理与用量可视化以及日志/任务/审计操作流，提升运维排障效率与可访问性。

## 变更

- **页面壳层与弹窗交互**（`console/web/index.html`、`console/web/style.css`、`console/web/app.js`）：
  - 移除 `index.html` 中重复的 `#deployment-overview` 节点，在运行状态下提供直达实例详情与性能监控的快捷入口，顶栏服务状态徽章可一键跳转对应实例。
  - 为查看类弹窗（监控放大图、下载目录、镜像来源设置）添加 `closedby="any"` 轻触背景关闭（并补齐 Safari 特性检测降级），使用 `dialog:modal` 与 `dialog::backdrop` 的 `overscroll-behavior: contain` 阻止背景滚动穿透，移除会引起布局抖动的 `body:has(...) { overflow: hidden }`。
  - 新增全局 `/` 快捷键聚焦当前页面搜索框；为标签导航增加单行横向滚动与渐进式边缘渐隐，为控件增加尊重 `prefers-reduced-motion` 的微交互反馈。
- **服务器与 GPU 实时监控图表**（`console/web/server-monitor.js`、`console/web/server-monitor.css`）：
  - 主机四象限图表与 GPU 卡片新增指针悬停十字准星、实时跟随浮层提示、柔和面积填充（使用 `<polygon>` 保持系列 `<path>` 语义与数量不变）及区间峰值读数。
  - 放大图表弹窗增加均值/峰值/最小汇总栏，支持指针悬停与键盘方向键逐点回看采样。
  - GPU 卡片展示实时温度（含高低温态提示）、功耗与显存带宽利用率徽章；磁盘容量条增加使用率百分比与高水位警示色；刷新时间增加状态指示灯。
- **实例性能与请求用量分析**（`console/web/ui/features/engine-performance.js`、`usage-analytics.js`、`performance.js`）：
  - 用不受 SVG 拉伸变形影响的定位圆点替代 `preserveAspectRatio="none"` 下的畸变圆点；新增跟随指针的数值浮层、均值/峰值徽章，以及回看历史时刻时一键“返回最新”的同步重置按钮。
  - 用量趋势图增加结构化带色标底部读数与悬停浮层；用量明细表重构为支持列头点击排序的语义化可排序表格（`command="--sort"` + 特性检测点击降级、`Intl.Collator` 文本排序与 `data-value` 数值排序、`moveBefore` 节点重排与无障碍状态播报）。
  - 请求质量面板补充成功率阈值色标并与主站配色对齐。
- **运行日志、执行任务与管理员审计**（`console/web/ui/features/logs.js`、`audit.js`、`app.js`）：
  - API 调用耗时柱状图新增 P50/P95/峰值摘要与悬停实时读数；请求详情补充状态码、耗时与一键复制请求 ID 按钮。
  - 模型/网关日志流新增搜索关键词安全高亮（纯 DOM `<mark>` 节点）、自动换行开关与一键复制筛选结果。
  - 执行任务页和管理员审计页新增可点击状态概览筛选条（与筛选下拉框双向同步），任务日志与审计动作支持一键复制，审计时间轴节点按操作结果着色。

## 验证

- 使用 `node --check` 校验全部修改的 7 个浏览器 ES 模块语法通过。
- 运行 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`（54 passed, 0 failed）、`cargo build --workspace`（含 `build.rs` 静态资源 gzip 打包）。
- 运行 `python3 scripts/smoke-console.py` 与 `python3 scripts/test-api-contract.py`，均全部通过。

## 限制

- 当前本机 Python 环境未安装 `playwright`，尚未直接执行 `scripts/test-server-monitor-ui.py` 与 `scripts/test-operations-ui.py` 的无头浏览器回归，已在代码层面逐项核对 DOM ID、选择器、SVG `<path>` 数量、坐标轴标签及可访问名称契约。
- `closedby="any"`、`commandfor`、`moveBefore` 与滚动驱动动画均为渐进增强，已在不支持的浏览器中提供等价交互降级。
