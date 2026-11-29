平台安装包为 `phyxi-console-linux-amd64-*.zip`。只安装控制台和执行器时，下载这个 ZIP 即可。

需要离线使用 Docker 版 vLLM 时，同时下载本 Release 中的全部 `phyxi-vllm-*` 文件，包括 JSON 清单和每个编号分卷。将它们与平台 ZIP 放在同一目录，保留原文件名。解压平台 ZIP，在包含 `install.sh` 的目录运行：

```bash
sudo bash install.sh
```

脚本会校验并导入 vLLM。已安装平台的服务器也可以把这些文件放在安装脚本旁，再运行同一条命令。导入成功后，在控制台的推理镜像页面选择本机镜像。启动推理前请准备模型权重、兼容的 NVIDIA 驱动和容器 GPU 环境。
