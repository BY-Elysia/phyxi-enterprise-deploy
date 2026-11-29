# 预构建控制台发布与快速部署

## 默认路径：服务器不编译

`Console release package` 工作流在 dev 的相关修改推送后自动运行，也支持手动触发。它先执行 Rust、接口和管理员安全检查，再在 GitHub 原生 AMD64 runner 构建镜像，生成按完整提交 SHA 命名的 Actions 安装包。沿用仓库访问权限，不创建公开镜像仓库或自动部署到服务器。

安装包包含压缩镜像、manifest.json（源码提交、镜像 ID、架构、SHA256）、SHA256SUMS、安装脚本与 Compose 文件。不含编译工具链、数据库、证书或密码。Actions 产物保存 30 天；长期版本应由运维归档下载包。在 main 手动触发工作流并勾选 publish_with_vllm，会在原生 AMD64 主机验证自动导入和控制台镜像检测，随后发布平台 ZIP 和 vLLM 附件到 GitHub Releases。

### 可选 vLLM 离线镜像

从同一个 Release 下载平台 ZIP 和所有 `phyxi-vllm-*` 附件。JSON 清单记录各分卷的大小、SHA256 和镜像身份。将分卷与清单放在 `install.sh` 旁，或放在解压目录的上一级并在该处保留原名的平台 ZIP。脚本自动检测分卷，校验后按编号流式导入 Docker。再次运行可以为同版本的控制台补装 vLLM，也可以复用内容一致的已有镜像。导入后可在控制台选择本机推理镜像。

发布使用仓库镜像目录默认 vLLM 版本的固定摘要，目标架构为 Linux AMD64。服务器需要为下载的分卷和 Docker 展开的镜像预留空间。运行模型还需要本地权重、兼容驱动及 NVIDIA 容器工具。

### 随包提供的 NVIDIA 容器工具

Linux AMD64 发布包的 `nvidia-toolkit/` 目录包含 NVIDIA Container Toolkit 和配套库，共四个 DEB。打包时从项目原用的 NVIDIA 官方仓库下载，逐个校验固定版本的 SHA256。

将**整个发布包**传入服务器，在解压目录运行 `sudo bash install.sh`。安装器把工具包留在宿主机，之后可以移走解压目录。需要 GPU 容器时，在「服务器 → 软件与依赖」执行「安装 NVIDIA 容器工具」。执行器检查工作负载、校验文件，再从本地安装和配置 Docker。请在维护窗口操作，Docker 配置生效时可能短暂中断控制台。基础环境为 Ubuntu 22.04 或 24.04、Docker 和可用的 NVIDIA 驱动。只部署控制台或运行本机 vLLM 时可跳过这个任务。

优先从本机发起、让服务器直接下载（RUN_ID 使用成功工作流的运行编号）：

```bash
python3 scripts/fetch-console-release.py --run RUN_ID \
  --ssh root@SERVER --output /opt/phyxi-release-COMMIT_SHA
```

本机需要已登录 gh；脚本核对成功工作流和提交 SHA，只把临时下载地址经 SSH stdin 传给服务器，GitHub 登录令牌不离开本机。服务器下载后核对源码版本、架构及镜像 SHA256，不启动容器；目标目录已存在会拒绝覆盖。随后进入该目录运行安装脚本。

若服务器无法访问产物存储，可在本机先下载并传入服务器：

```bash
gh run download RUN_ID --repo BY-Elysia/phyxi-enterprise-deploy \
  --name phyxi-console-linux-amd64-COMMIT_SHA --dir console-release
scp -r console-release root@SERVER:/opt/phyxi-release
```

### 安装控制台与宿主机执行器

服务器需要 Docker Engine、Compose 插件、systemd 和 Python 3。在解压目录执行：

```bash
sudo bash install.sh
```

首次安装时输入并确认 `admin` 密码（12–256 字节）。脚本校验并导入本地镜像，安装 systemd 执行器，启动控制台并等待健康检查通过。数据默认保存在 `/srv/phyxi/data`。控制台监听服务器的 `127.0.0.1:8765`。在自己的电脑运行 `ssh -L 18765:127.0.0.1:8765 用户名@服务器地址`，打开 `http://127.0.0.1:18765` 登录。

再次运行会沿用数据目录和管理员密码。已健康运行的同版本会直接返回。升级前请等待当前任务结束；自定义模型目录和执行器配置见[执行器说明](executor-architecture.md)。

### 旧版直连 Docker 的控制台

也可使用已有镜像仓库（建议不可变提交标签或 digest）：

```bash
python3 scripts/bootstrap-console.py --data-dir /srv/phyxi/data \
  --image REGISTRY/phyxi-console:COMMIT_SHA --gpu
```

本地存在该镜像则直接复用，否则仅拉取一次；实际运行固定为解析到的镜像 ID，不在重启时追踪可变标签。初始化后的 `/srv/phyxi/data/console.env` 记录数据目录和固定镜像 ID，后续命令使用这个环境文件。

## 更新旧版直连 Docker 的控制台

不要对已有目录再次运行初始化脚本。先验证新包并获取其固定镜像 ID：

```bash
python3 scripts/console-image.py --bundle /opt/phyxi-release
```

导入命令不会修改容器或凭据。按维护流程备份后，将 `console.env` 中 PHYXI_CONTROL_IMAGE 改为验证得到的 ID，并显式启动新版本；失败时恢复旧 ID。保留旧镜像，不自动清理：

```bash
docker compose --env-file /srv/phyxi/data/console.env \
  -f deployment/compose.console-only.yaml -f deployment/compose.gpu-utility.yaml \
  up -d --no-build --pull never --wait console
```

此更新仅操作控制台；不自动升级接入组件或模型。首次部署的旧版本若使用项目 .env，需要显式迁移到记录镜像 ID 的 console.env，不能假定文件已经存在。

## 构建优化与边界

CI 使用原生 AMD64 构建，避免 Mac ARM 模拟编译；Dockerfile 将依赖编译与业务源码分层，前端修改不重复编译全部依赖。CI 通过 BuildKit GHA 缓存复用镜像层，Rust 校验也有依赖缓存。镜像导出使用低压缩级别，Actions 对已压缩文件不再次压缩。

构建缓存参考 [Docker 官方说明](https://docs.docker.com/build/cache/backends/gha/)。CI 仍需网络和首次构建时间；优化是把这些工作移到发布前，不保证所有网络环境的固定部署秒数。SHA256 用于完整性检查，不替代可信产物来源；下载应选择本仓库成功的工作流。

源码现场构建仍可显式使用 --build，仅供开发或应急，不是服务器默认安装路径。

2026-11-14 实测：在已有 Docker 和基础镜像层的验证服务器，直接下载及校验约 13 秒，镜像校验/导入约 3 秒。仅作该次环境记录，冷导入和其他网络需另测。Docker/containerd 可能在导入时改变索引 ID；工具通过实际镜像 config 内容摘要核对后固定目标引擎的 ID，不仅检查标签。
