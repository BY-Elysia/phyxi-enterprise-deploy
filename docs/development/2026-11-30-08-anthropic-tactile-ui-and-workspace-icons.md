# 替换工作区与笑脸图标并引入 Anthropic 风格触感交互体系

## 目标
- 移除不美观的笑脸图标；将 API 项目（工作区）从模型厂商 Logo 更换为代表开发者工作区（类似 Claude Code / Codex）的终端窗口通用图标，模型与推理引擎继续保留各自品牌/引擎图标。
- 全面替换突兀的蓝色主按钮与蓝色高亮框（含登录页），参考 Anthropic 官网的柔和温润配色、圆角比例与悬停/按压触感交互重塑全站可点击方框与按钮。

## 变更
- `console/web/ui/icons.js`
  - 删除 `smollm` 笑脸图标，无官方品牌的本地模型权重回退至简洁几何立方体或对应推理引擎标志（如 CPU 芯片）。
  - API 项目（`workspaces`）固定使用终端工作区图标（圆角窗口 + `>_` 提示符，炭黑边框搭配朱红提示符），不再借用模型厂商 Logo。
- `console/web/style.css`、`console/web/server-monitor.css`、`console/web/index.html`、`console/web/ui/features/record-editor.js`
  - 移除全站突兀的蓝色主按钮与蓝框（包括登录页、主 CTA、网关生效提示、筛选激活态、服务器刷新按钮），统一采用 Anthropic 风格温润炭黑（`#141413` / `#1c1917`）、`9px–10px` 柔和圆角与暖灰中性边框（`#d6d5cf` / `#e2e1dc`）。
  - 为主按钮、次按钮、模式选择卡、详情关联卡片与筛选胶囊统一添加丝滑悬停微抬（`translateY(-1px)` + 柔和环境阴影 + 箭头轻移）与点击按压回弹（`scale(0.985)`），登录页输入框改为柔和炭黑聚焦光环。

## 验证
- `node --check console/web/ui/icons.js console/web/ui/features/record-editor.js` 通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 本地 Python 环境未安装 Playwright，未直接运行浏览器端自动化脚本；所有视觉与交互变更仅作用于图标与样式层，未改动任何 API、DOM 选择器或按钮无障碍文案。
