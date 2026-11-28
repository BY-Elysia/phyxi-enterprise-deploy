> 新部署请使用 [控制台与宿主机执行器架构](executor-architecture.md) 和 `scripts/install-executor.py`。下文保留旧版迁移参考，旧版控制台直连 Docker 不再是推荐架构。

# 首次只安装控制台，后续通过页面部署

## 部署顺序

默认使用[预构建发布包](prebuilt-release.md)，服务器不现场编译。

首次安装只运行 PhyXi 控制台一个应用容器，Nginx 和模型按需启动，不要求准备域名与企业证书。后续企业网关、HTTPS 管理入口、证书和项目仍然保留，通过控制台显式设置和启用。

Docker 是运行控制台容器的前提。GPU 驱动和 NVIDIA Container Toolkit 属于宿主机基础设施，不在容器内部安装替代品；首次安装前准备，页面会检测其状态。本次不新增任意宿主机命令执行接口。

```bash
# 在项目根目录，先确认 Docker 已安装并运行
python3 scripts/bootstrap-console.py --data-dir /srv/phyxi/data --bundle /opt/phyxi-release
# 脚本交互读取管理员密码，不写入命令参数或明文配置
```

NVIDIA 服务器在已安装驱动和 NVIDIA Container Toolkit 后，初始化命令加 `--gpu`；这只向控制台提供 GPU 检测所需的 utility 能力，不启动推理容器。更新时同样追加 `-f deployment/compose.gpu-utility.yaml`。本地无 NVIDIA 的测试环境省略。

脚本仅用于全新状态目录，已有目录拒绝初始化。管理员固定 admin。控制台只监听服务器 127.0.0.1:8765，初始访问通过加密 SSH 隧道：

```bash
ssh -N -L 8765:127.0.0.1:8765 root@SERVER
# 本机浏览器访问 http://127.0.0.1:8765
```

该模式文件为 `deployment/compose.console-only.yaml`，不要与企业 Compose 同时使用同一目录。控制台有 Docker socket 权限，是管理信任边界；只有运维应能登录。

## 页面流程

1. 在「服务器 → 软件与依赖」点击「准备网关服务」。控制台检查配置的 Nginx 镜像，按需下载，启动属于当前安装的网关容器并等待健康检查。再次执行会恢复同一个容器。
2. **模型权重 / 推理引擎镜像 / 推理参数**：分别准备，部署实例组合后启动。首次不自动拉取 vLLM 或 SGLang，也不自动下载模型。
3. **企业网关**：创建域名、监听 IP、允许来源和证书配置；上传企业证书。业务入口绑定已运行的部署，再显式启动。与“组件容器已运行”不同，此时才开放模型 HTTPS 接口。
4. **模型 API 接入**：选择网关和部署实例，在「团队」新建团队并添加成员，邀请成员激活账号并登录开发者中心自助管理密钥，在「接口文档」查看调用示例。
5. **企业网关 → 启用企业管理入口**：无需关联运行模型；使用此配置的域名、监听 IP、允许来源及经校验的企业证书，在固定 8443 端口开放管理员控制台。初始 SSH 入口保留。管理入口必须使用企业证书，自签联调继续使用 SSH。管理员响应 Cookie 由 Nginx 强制设置 Secure、HttpOnly、SameSite=Strict。
6. “关闭企业管理入口”仅关闭管理 HTTPS；“停止网关”停业务监听；“停止网关服务”停止 Nginx 容器，需先停止业务网关，也会中断企业管理入口，SSH 控制台仍可用。

管理入口与业务入口应使用不同端口。管理入口设置会立即使用所选网关草稿的域名/来源/证书，后续更改草稿需再次显式应用。首次版本只提供一个企业管理入口，后一次应用替换前一次；更换证书先校验，Nginx 配置检查失败恢复旧文件。

## 网络与持久化

此模式使用 Linux Docker host 网络。控制台默认回环端口为 8765，Nginx 健康检查使用 18765。Nginx 将业务请求转给平台内置的模型 API，由它检查成员密钥和项目授权，再调用模型。

控制台持有状态目录。Nginx 只挂载 gateway 子目录，使用自动重启策略和有界日志。

## 更新与验证

```bash
docker compose --env-file /srv/phyxi/data/console.env -f deployment/compose.console-only.yaml up -d --no-build --pull never --wait console
```

升级前备份状态。旧版本部署的独立 access 容器按[升级说明](docker.md#升级已有安装)单独清理。

真实 Docker 集成测试（先构建测试镜像）：

```bash
docker build -t phyxi-console:managed-test .
python3 scripts/test-managed-services.py
```

测试拒绝任何已存在的 `phyxi-managed-gateway`、`phyxi-test-managed-console`，只清理本次创建的容器 ID。验证首次无组件、按需部署、幂等恢复、HTTPS 管理登录、停止/重启和外部同名容器拒绝；不启动推理模型，不声称 GPU 推理验证通过。
