# 区分服务排障、后台执行与管理员审计

## 目标

侧栏保留「运行日志」和「操作记录」。

## 变更

运行日志集中展示服务输出及单次 API 调用。旧网关请求书签保留项目筛选，跳转到统一请求列表。请求耗时图、键盘导航和列表共用一个详情面板。操作记录内的执行任务展示后台作业、执行事件及相关配置，管理员审计按日期组织账号、来源、操作和提交结果。

返回 202 的任务提交与取消接口通过 Location 标明具体任务，授权中间件持久化对应 ID。分离部署的控制台读取本机管理员审计，并保留执行器返回的任务链接。已有数据库增加可空字段。没有关联 ID 的历史事件保持原样；旧任务可按 ID 从最近列表以外单独读取。共享 admin 账号仍按同一账号记录。

设计参考了 [Grafana Explore](https://grafana.com/docs/grafana/latest/explore/logs-integration/) 的日志详情、[GitHub Actions](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs) 的执行详情与[组织审计](https://docs.github.com/en/organizations/keeping-your-organization-secure/managing-security-settings-for-your-organization/reviewing-the-audit-log-for-your-organization)的活动记录。

## 验证

本地验证包括 Rust 格式、Clippy、工作区测试、冒烟、API 契约、分离执行器集成和桌面/窄屏浏览器回归。另在本地已部署的控制台检查了三个视图和实际记录。

## 限制

此次测试覆盖界面和记录关联，未执行 GPU 推理或远程部署。
