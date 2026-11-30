# 优化网关图标与列表状态展示

## 目标
- 替换网关卡片与导航中突兀的绿色盾牌图标，并消除网关列表右侧多余的悬浮小字（如「可以启动」「配置已生效」）与错位空白。

## 变更
- `console/web/ui/icons.js`、`console/web/app.js`
  - 将网关图标替换为极简几何地球（网络入口）线条图标，采用柔和珠灰底色（`#f2f3f5`）与石墨深灰线条（`#27272a`），并同步更新侧边栏 `navPaths.gateways` 保持全站一致。
  - 重构 `refreshGatewayList`，改用与部署实例列表一致的 `.resource-state` 圆点胶囊展示网关运行状态；正常空闲或配置已生效时不再渲染多余小字，仅在存在待处理提示（如缺少证书、配置未生效、阻塞原因）时以紧凑行内提示胶囊展示。
- `console/web/ui/catalog.js`
  - 将网关状态加载占位统一为 `.resource-state` 胶囊样式。
- `console/web/style.css`
  - 移除 `.gateway-list-state` 的旧版 `min-width: 190px` 占位空白，将其与 `.gateway-list-hint` 调整为紧凑行内胶囊布局，并补齐运行中与执行中状态的圆点胶囊配色。

## 验证
- `node --check console/web/app.js console/web/ui/icons.js console/web/ui/catalog.js` 通过。
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`、`python3 scripts/smoke-console.py`、`python3 scripts/test-api-contract.py` 全部通过。
- `python3 scripts/check-dev-note.py --staged` 校验通过。

## 限制
- 仅调整网关图标与列表卡片状态呈现，未改动网关就绪检查与启停逻辑。
