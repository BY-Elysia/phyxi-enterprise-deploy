# 迁移参考

当前控制台及部署入口见[项目说明](../README.md)。早期专为八卡 H20、GLM 和单一工作站项目编写的部署脚本、配置及适配源码保存在[历史版本](https://github.com/BY-Elysia/phyxi-enterprise-deploy/tree/7373f131f6ee731711283e85291cb6b7803f8ec3/legacy)。

此目录保留旧版客户端的协议验证、负载测试和 OpenCode 进程管理脚本。使用这些脚本时显式传入服务地址、CA、凭据文件和模型名。当前平台用户可从项目接口文档导出相应的客户端配置。旧协议的隔离验证可运行 `python3 legacy/scripts/test-cpu-runtime.py`。
