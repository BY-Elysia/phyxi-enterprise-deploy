# 独立配置与组合使用

## 数据与职责

| 配置类型 | 保存内容 | 引用 |
|---|---|---|
| models | 服务模型名、服务器路径、可选固定版本下载来源 | 无 |
| images | 引擎类型、Docker 标签或摘要地址；执行时固定本地镜像 ID | 无 |
| runtimes | vLLM/SGLang/CPU 后端、上下文、并发、显存比例、解析器、验收能力 | 无 |
| deployments | 名称、服务模型名、GPU UUID、端口 | model、image、runtime |
| gateways | 域名、网段、TLS/CA、监听地址 | 兼容入口可绑定 deployment |
| workspaces | 接入版本、客户端凭据环境变量名、生成预设 | gateway、deployment |

部署和网关可先保存草稿。API 项目必须选择已有的接入网关和部署实例，两者都可以离线。非空引用必须存在。保存独立配置只检查自身字段；启动部署时验证完整组合（包括 GGUF/目录、GPU UUID/TP、上下文与并发限制）。CPU 后端不要求镜像。无需企业 CA 即可启动模型；企业 CA 属于网关。项目发布客户端可调用的模型和文档，允许选择已保存的离线实例。

### 本机 vLLM 的设备选择

在部署实例中选择「本机 vLLM」、已安装的程序、模型目录和 vLLM 推理参数。控制台从执行环境的 PATH、虚拟环境以及 `PHYXI_VLLM_BIN` 登记的绝对路径发现程序。

- GPU UUID 留空时，由本机 vLLM 后端在可见设备中选择，使用 TP=1、PP=1。能用哪些设备取决于安装的 vLLM 后端。共享 NVIDIA 主机需要独占指定显卡时，应填写对应 UUID。
- 填写 NVIDIA GPU UUID 后，控制台确认设备存在并限制进程可见设备。所选卡上已有 NVIDIA 计算进程时拒绝启动；单纯的显存占用（例如桌面显示服务）允许继续启动，可用显存是否足够由推理引擎在加载时判断。容器 GPU 部署同样执行此检查。
- 启动完成以模型接口返回配置的服务模型名为准。停止时核对托管进程组的退出状态。按卡显存和 GPU 进程统计仅用于显式分配的 NVIDIA 设备。

多个草稿可以复用同一配置。每次修改递增修订号，陈旧修订写入被拒绝。每类默认最多 1000 条，可通过 `PHYXI_MAX_RECORDS_PER_KIND` 调整，不接受任意启动 shell 参数。不允许删除仍有引用的记录或正在使用的部署/网关对象。

## 生命周期与快照

启动时解析引用并保存所有依赖的名称、ID、修订号和内容。运行时读取任务快照，不读取后来修改的配置库。停止根据实例启动任务判断归属，不会因同名或相同配置而误停别的部署。绑定模型的兼容网关随模型生命周期处理。独立项目入口可以继续提供文档与模型目录。

模型验收比较选定组合与真实运行配置，草稿偏离时拒绝验收。配置了直连实例的兼容网关在启动时绑定已运行的实例，其验收和发布使用该快照。独立容器模式可在线应用网关草稿，原生模式仍需停止后重新启动，之后重新验收发布。模型换版仍需停机窗口；没有自动切流。

项目首次保存完整绑定后生成接入版本。之后修改草稿，在「接口文档」应用后切换已有个人密钥的目标。接口文档、请求示例、导出和实际路由使用同一个已发布版本。旧共享入口已停用。详见 [模型 API 接入](workspace-api.md)。

## HTTP API

企业模式使用管理员会话 Cookie，写操作另需 CSRF；仅本地兼容模式接受控制台 Bearer Token。浏览器不直接接触 Docker socket。

- `GET /api/presets`：只返回推理引擎镜像、模型仓库及下载站点预设，不下载资源。
- `GET /api/models/{id}/status`：检查本地权重与下载清单是否完整。
- `GET /api/models/local-paths`：列出权重根目录。传入 `root=/` 从执行器可见的文件系统根目录浏览。指定 `path` 可查看该位置的一层目录及 GGUF 文件。
- `GET /api/catalog`：读取独立配置库。
- `PUT /api/catalog/{kind}/{id}`：`{"name":"名称","revision":0,"data":{...}}`；创建修订为 0，更新传读取到的修订号。
- 从服务器添加已有权重时，PUT 加 `local=true`，提交服务器绝对路径，路径可由浏览接口返回。检测目录配置、权重分片或 GGUF 文件头通过后保存。
- 从服务器添加已有镜像时，PUT 加 `local=true` 并提交检测到的本地镜像 ID。保存时复核引擎、平台和 ID。
- `DELETE /api/catalog/{kind}/{id}`：被引用或运行中的对象拒绝删除。
- `GET /api/deployments/{id}/preview`：检查组合并返回最终 Config 和依赖快照。
- `GET /api/images/{id}/status`：读取本地 Docker 镜像 ID、架构、大小及标签，不启动容器。
- `GET /api/images/local?engine=vllm`：检测系统 Docker 中平台匹配、仓库名可识别的 vLLM 镜像，返回标签、架构、大小和不可变 ID。也支持 `sglang` 与 `lmdeploy`。直接运行的 Python 进程不属于镜像。
- `GET /api/workspaces/{id}/export`：导出客户端配置，包括已发布的 API 地址、模型、凭据环境变量及 OpenCode 配置。
- `POST /api/actions/{action}?kind={kind}&id={id}`：作用于明确对象的操作。
  - models：download
  - images：pull_image
  - deployments：start、redeploy、restore、stop、verify
  - gateways：certificate、gateway_start、gateway_apply、gateway_stop、verify、publish
- `GET /api/jobs`：返回操作记录与完整 composition 快照。
- `GET /api/jobs/{id}/events?tail=true`：最近 200 条；原 `after` 游标仍可使用。

服务器级 prepare/cancel 不要求配置对象。旧 `/config`、`/gateway` 和无作用域的 actions 保留兼容现有验收脚本；旧配置在首次升级迁移一次，之后兼容接口不再同步修改新配置库。新前端只使用有作用域的模型和网关操作。旧版启动的存量模型没有组合归属时需先使用原接口停止，再用新部署对象启动。

## 验证

```bash
python3 scripts/test-composition.py
python3 scripts/test-composition.py \
  --llama /absolute/path/llama-server \
  --model /absolute/path/small-model.gguf \
  --nginx /absolute/path/nginx
```

默认使用隔离的协议模拟器测试 CRUD、引用、修订、组合、归属和持久化。传入三个实际文件路径后测试 <200 MiB GGUF、单并发、512 上下文的真实 CPU 推理，以及 TLS 网关、发布与快照一致性；测试结束清理自身实例。GPU/vLLM 和企业 CA 仍需服务器实机验收。

## 资源准备

`models.source` 包含 repo、revision、endpoint、可选 file。支持官方/HF 镜像站仓库 URL 或 owner/name；main/tag 保存时解析为固定 commit，endpoint 限定官方与 hf-mirror。目录来源需下载清单与实际文件一致，自行准备的本地目录至少检查 config.json 和非空权重文件；完整可加载性由推理引擎判断。

images.engine 与 runtimes.engine 必须一致。GPU 部署读取已存在的本地镜像 ID，以 `--pull never` 和离线模型环境变量启动；缺少资源时要求用户先执行 download / pull_image，不隐式下载。预设与自定义地址使用相同准备流程。验证：`python3 scripts/test-presets.py`。

## 企业接口与应用语义

- `GET /api/deployments/{id}/comparison`：草稿、实际运行快照、字段差异及准备错误；不会应用配置。
- `POST /api/actions/redeploy?kind=deployments&id=…`：停止所属模型及关联网关，以冻结组合重新启动；保留旧快照，无自动回滚。
- `POST /api/gateways/{id}/certificate`：revision、certificate、private_key、ca；校验证书后保存草稿，不立即生效。
- `POST /api/actions/gateway_apply?kind=gateways&id=…`：独立 Nginx 业务网关在线应用；先验证证书与配置，再重载并确认摘要。
- `GET/POST /api/workspaces/{id}/credential`：已停用，返回 HTTP 410。成员通过管理员创建的一次性邀请自行生成密钥。
- `GET /api/workspaces/{id}/requests`：兼容入口的项目请求元数据。个人密钥入口的调用记录由 GET /api/usage 提供。
- `GET /api/audit`：管理操作记录；共享账号不能区分具体个人。

服务模型名由部署指定，留空时继承旧模型记录中的 model_name，保持存量配置兼容。企业容器内固定模型端口 8000，不发布宿主机端口。备份恢复使用离线 CLI，详见 Docker 运维说明。
