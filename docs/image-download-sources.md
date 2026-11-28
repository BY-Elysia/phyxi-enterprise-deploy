# 镜像下载来源

## 决策与使用

单服务器不增加 Harbor 或代理容器，不修改 Docker 全局 registry-mirrors。执行器在拉取前显式解析地址；控制台在“推理引擎镜像 → 镜像下载来源”配置。

- DaoCloud 公共镜像：显式选择后使用前缀 `m.daocloud.io/docker.io`，用于全部 Docker Hub 镜像，包括三个推理引擎、网关及自定义 Hub 镜像。私有 Hub 镜像请选择直连或企业代理，公共代理会收到所请求的仓库名。
- 企业仓库代理：填写如 `registry.company.example/dockerhub`；仓库需提前同步所选版本并保留上述路径，不能只提供一个空仓库。私有仓库认证由运维在执行器宿主机的 Docker 配置中准备，界面不收集或显示仓库密码。
- 新安装默认直接使用原始地址。升级时，已保存的旧版 `mode: "default"` 继续使用 DaoCloud。
- 自定义完整地址：推理引擎配置和 Nginx 地址均可填写企业自己的路径，如 `registry.company.example/ai/vllm:approved`。Docker Hub 以外的显式仓库地址原样使用。

可选手工 Compose 模板使用同一默认 Nginx 地址，运维通过 `PHYXI_NGINX_IMAGE` 覆盖；这些手工模板不读取控制台数据库或 JSON 设置。

模型权重默认从 Hugging Face 官方站 获取元数据及权重文件，可通过下载站点或 PHYXI_HF_ENDPOINT 改选 hf-mirror.com。模型仓库链接只标识仓库，所选下载站点决定实际来源。构建控制台的基础镜像也默认使用 docker.io/library，可用构建参数 HUB_LIBRARY 指定镜像前缀。

保存来源不会下载镜像，也不重启服务；只影响下一次准备与检查。切换来源后按新地址检查本地镜像；导入离线镜像时应保留实际下载地址的标签/摘要，或把镜像配置改为导入的完整地址/不可变 ID。已有 Nginx 容器恢复时沿用其镜像，此设置不自动升级它。

## 版本与安全边界

预设固定官方摘要，由 Docker 校验下载内容。vLLM v0.11.0、SGLang v0.5.5 是现有版本的固定化，不表示最新版本或已通过当前 GPU 推理验收。用户可自定义版本。启动模型及新建 Nginx 时解析本地不可变镜像 ID，使用 `--pull never`。

- Nginx 1.28-bookworm：`sha256:552e7481ca93ffccd046aa658dbbed22caefbc09c66fa7cd247cbb90b8a5c609`
- vLLM v0.11.0：`sha256:014a95f21c9edf6abe0aea6b07353f96baa4ec291c427bb1176dc7c93a85845c`
- SGLang v0.5.5：`sha256:5877b90ffcdba23b6072ee90a2f3ab046e926be19dd828074a6956a0c6c77ba5`

镜像来源保存到执行器数据目录 `image-sources.json`（0600），纳入加密备份。接口沿用管理员登录、CSRF 与管理审计，执行任务时禁止修改来源。失败明确显示实际地址及诊断日志，不静默切换其他公共服务。下载可取消，单次最多四小时；Docker 保留已完成层，重试不承诺未完成层按字节续传。
