# PhySpace 模型管理控制台

PhySpace 把单台服务器上的推理服务通过 HTTPS 开放给团队。运维人员在控制台准备权重、启停模型、配置网关和查看推理性能。开发者用个人 API Key 调用 OpenAI 兼容接口，在开发者中心查看自己获准使用的模型、调用示例和用量。

一台服务器可以保存多套部署配置，同时运行一个由控制台托管的模型实例。多个 API 项目可以共用这个实例。

## 快速开始

**本地体验。** 安装 Rust stable 和 C 编译器，在仓库根目录运行以下命令。

```bash
cargo build --release --workspace --locked
./target/release/phyxi-console
```

打开 `http://127.0.0.1:8765`。首次使用空状态目录启动时，用 `.phyxi-console/token` 中的开发访问令牌登录。启动控制台本身无需模型权重。可通过 `PHYXI_PORT` 和 `PHYXI_STATE_DIR` 指定其他端口和状态目录。

**服务器安装。** 在 Ubuntu 22.04 或 24.04 上，解压预构建安装包，执行 `sudo bash install.sh` 并按提示设置管理员密码。脚本自动导入镜像，启动控制台容器和同机的 systemd 执行器。执行器负责访问模型目录、设备和 Docker，控制台容器通过 Unix socket 提交任务。[获取和校验安装包](docs/prebuilt-release.md) · [安装执行器与控制台](docs/executor-architecture.md)

**离线使用 vLLM。** 从 [GitHub Releases](https://github.com/BY-Elysia/phyxi-enterprise-deploy/releases/latest) 下载平台 ZIP，以及同一版本的全部 `phyxi-vllm-*` 附件（清单和分卷）。把这些文件放在一起，解压平台 ZIP，运行同一个 `sudo bash install.sh` 即可自动导入镜像。只装平台时只下载 ZIP。模型权重可单独拷入服务器。

## 选择推理方式

| 已有环境 | 在控制台中如何使用 |
| --- | --- |
| 本机安装了 vLLM | 直接启动和停止本机 vLLM 进程。单设备可留空 GPU UUID，由引擎选择设备。显式分配 NVIDIA GPU 时按 UUID 检查占用。 |
| 服务器通过 Docker 运行推理 | 单独准备 vLLM、SGLang 或 LMDeploy 镜像。在部署实例中选择镜像、权重和 GPU，启动时创建模型容器。 |
| 已有 OpenAI 兼容模型服务 | 登记服务地址和模型名，接入网关。进程启停由原部署工具管理。 |
| 本机只有 CPU，需要验证流程 | 使用 llama.cpp 和小型 GGUF 验证模型启动、HTTPS 调用和停止。[本地验证](docs/local-validation.md) |

Docker Hub 镜像默认通过 DaoCloud 获取，模型权重默认从 hf-mirror.com 下载。导入已有权重、使用企业镜像仓库及切换下载站点的设置见[下载来源](docs/image-download-sources.md)。

## 从模型到第一次调用

1. **保存部署实例。** 在「模型权重」选择服务器已有的模型目录或文件，也可下载固定版本的权重。配置推理引擎、推理参数和服务模型名，保存实例。
2. **开通 API 项目。** 在「网关」配置客户端可访问的 HTTPS 地址和证书并启动网关。在「模型 API 接入」新建项目，选定网关和已保存的实例。模型离线时也可以配置项目、查看接口文档。
3. **为成员授权。** 管理员创建团队、授予项目权限并邀请成员。成员激活账号后，通过网关的 `/workspace/docs` 登录开发者中心，自行创建个人 API Key。密钥明文仅在创建时显示一次。
4. **调用模型。** 管理员启动实例后，成员从项目文档复制服务模型名和请求示例。文档同时提供 OpenAPI 描述和 OpenCode 配置。[团队与 API 接入指南](docs/workspace-api.md)

例如，将项目文档中的 API 地址（以 `/workspace/v1` 结尾）和个人密钥分别放入 `OPENAI_BASE_URL` 和 `OPENAI_API_KEY`，即可查询获准使用的模型。对话接口为同一地址下的 `POST /chat/completions`，支持流式返回。

```bash
curl "$OPENAI_BASE_URL/models" -H "Authorization: Bearer $OPENAI_API_KEY"
```

## 监控与排障

| 要回答的问题 | 去哪里看 |
| --- | --- |
| 哪个项目或成员调用了模型，消耗了多少 Token？ | 「模型服务监控」中的「请求与用量」可按项目、成员和时间筛选，查看输入与输出 Token、请求耗时、状态码和请求 ID。 |
| 响应慢在首个 Token，还是后续生成？ | 「模型服务监控」中的实例性能可对照首 Token 延迟、生成速度、排队和 KV 缓存指标。可用指标取决于引擎上报的数据。 |
| 是否遇到设备瓶颈？ | 在同一时间段对照实例负载和 GPU 利用率、显存与功耗。设备采样反映整张卡的负载。[监控指标与单位](docs/server-monitoring.md) |
| 实例启动失败，或上线后调用异常？ | 从「操作记录」查看启动任务的失败阶段和配置快照，从「运行日志」查看对应模型或网关的输出。上线前可在「验收与发布」验证真实调用并保存发布记录。 |

## 进一步阅读

- [部署配置与实例生命周期](docs/composition.md) · [推理镜像目录](docs/image-catalog.md) · [vLLM 参数](docs/vllm-parameters.md)
- [运维、备份与恢复](docs/operations.md) · [服务器验证记录](docs/server-validation.md)
- [架构与职责](docs/architecture.md) · [开发与测试](docs/development.md)
