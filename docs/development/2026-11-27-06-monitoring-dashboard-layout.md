# 模型服务监控页面布局

## 目标

让管理员直接对照同一时刻的负载、延迟和设备状态，并能从请求规模进入具体模型或项目的用量明细。

## 变更

实例性能使用共享时间轴的趋势图。每张图可独立选择指标，GPU 面板按设备分组。没有可用样本的指标自动隐藏，离线时可以从监控页进入相应的部署详情。宽屏采用两列，窄屏采用一列。

请求与用量将累计 Token 和请求结果放在顶部。按时间累计的输入、输出和缓存 Token 使用分组柱图。速率和延迟保留折线，图例和时间游标都可操作。请求质量显示统计值和各自的有效样本数。项目、模型、成员和密钥的分组明细在图表下方，诊断和逐条请求按需展开。

布局参考 Grafana 的指标分组和分层查看方法，以及 vLLM 的性能与请求看板。参考资料见 [Grafana dashboard best practices](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/best-practices/) 和 [vLLM Monitoring Dashboards](https://docs.vllm.ai/en/v0.22.1/examples/observability/dashboards/)。

## 验证

浏览器回归覆盖四类同时展示的指标、联动时间游标、GPU 指标切换、时间与实例筛选、离线入口、柱图与折线切换及 390 像素宽布局。

## 限制

截图使用隔离测试数据。本次调整使用既有采样和用量接口。
