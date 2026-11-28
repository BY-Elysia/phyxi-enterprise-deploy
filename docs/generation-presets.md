# 项目生成预设

在“模型 API 接入 → 项目 → 请求参数”直接编辑每次请求的默认生成参数。一个项目保存一套预设，不同项目互不影响。留空表示不发送该字段，沿用服务默认；显式的 0 会保留。点击“清空参数”并保存可移除全部默认值。

| 字段 | 校验范围 |
|---|---|
| temperature | 0–2 |
| top_p | 大于 0 且不超过 1 |
| max_tokens | 1–4294967295 整数，实际还受模型上下文和输入长度限制 |
| frequency_penalty / presence_penalty | -2–2 |
| seed | 0–4294967295 整数；不承诺跨版本/硬件复现 |
| stop | JSON 字符串数组，最多 4 项；每项非空、最多 1024 UTF-8 字节，不含 NUL |

停止序列保留首尾空格和换行。例如 `["\nEND", "结束"]`；`[]` 表示显式清空停止序列。通常优先调整 temperature 或 top_p 其中一项。

这些参数由客户端随请求发送，可在调用时覆盖。保存不会重启模型，不修改运行参数、网关策略或已发出的请求；已有客户端需重新导入配置。服务端和模型是否支持某参数仍以实际引擎为准。

## 试跑当前预设

在项目的“模型试跑”页输入问题，点击“发送”。控制台将已保存的参数和活动实例的模型名发给模型接口，页面展示请求与完整 JSON 响应，包括结束原因。该操作可单独验证生成参数。客户端密钥、TLS 和网关转发通过网关验收检查。

`POST /api/workspaces/{id}/preview` 接收 `{"prompt":"问题"}`，返回任务 ID 与实际请求。`GET /api/workspaces/{id}/preview/{job}` 返回进度和结果。管理员可在任务记录中取消试跑。

## API 与导出

`PUT /api/catalog/workspaces/{id}` 的 `data` 增加可选 `generation` 对象；旧记录缺失该字段时等价于空预设。保留原修订号校验。

```json
{
  "name": "开发项目",
  "revision": 0,
  "data": {
    "gateway": "gateway-id",
    "deployment": "deployment-id",
    "credential_env": "OPENAI_API_KEY",
    "generation": {
      "temperature": 0.3,
      "top_p": 0.9,
      "max_tokens": 2048,
      "stop": ["\nEND"]
    }
  }
}
```

「接口文档」中的示例与下载使用项目已发布的生成预设。编辑后在「接口文档」确认并应用新版本。下载的配置包包含 `base_url`、`model`、`credential_env`、`generation`、`request_template` 和 `opencode_v2`。将示例中的 messages 替换为实际消息，使用个人密钥向项目的 API 地址下的 `/chat/completions` 提交请求。

「下载 OpenCode 配置」生成可直接使用的 opencode.json。生成预设写入 `providers.phyxi.models.<model>.body`，凭据从项目指定的环境变量读取。可用本地 OpenCode 和 TLS 网关复测，步骤见 [模型 API 接入](workspace-api.md)。
