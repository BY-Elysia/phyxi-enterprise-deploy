# 重新设计登录页面与胶囊立体登录按钮

## 目标
- 彻底重构原先割裂的左右双栏登录页与呆板矩形登录按钮，打造简洁通透、质感细腻的居中圆角登录体验。

## 变更
- `console/web/login.html`、`console/web/login.js`
  - 重构为居中悬浮卡片布局（`.login-shell` + `.login-card`），顶部居中展示 PhySpace 标志与简洁标题。
  - 在密码输入框内新增显示/隐藏密码切换按钮（`#password-toggle`），提升输入体验；保留全部既有登录逻辑与 DOM ID 契约。
- `console/web/style.css`
  - 为登录页打造柔光珠白渐变背景与 `24px` 同心圆角悬浮白卡（轻磨砂背景 + 多层柔和阴影），输入框采用 `12px` 圆角与轻灰至纯白的柔和聚焦过渡，错误提示改为柔和浅红提示条。
  - 重新设计登录按钮（`.login-submit-btn`）为全圆角胶囊形态（`999px`），搭配细腻亚光石墨微渐变、顶部微高光、悬停轻浮与右移箭头（`→`）微交互以及按压回弹手感。

## 验证
- `node --check console/web/login.js` 通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 仅重构登录页视觉与交互体验，未改动认证接口与安全策略。
