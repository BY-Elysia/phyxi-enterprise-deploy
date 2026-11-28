//! Host-installed vLLM and read-only discovery of a local OpenAI-compatible service.
use crate::{config::Config, process::Managed, runtime::Runtime, store::Store};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::process::Command;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Container,
    Native,
    External,
}

pub fn binaries() -> Vec<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let mut paths = Vec::new();
    if let Some(configured) = std::env::var_os("PHYXI_VLLM_BIN") {
        paths.extend(std::env::split_paths(&configured));
    }
    for key in ["VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Some(root) = std::env::var_os(key) {
            paths.push(PathBuf::from(root).join("bin/vllm"))
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&path).map(|p| p.join("vllm")));
    }
    let mut paths: Vec<_> = paths
        .into_iter()
        .filter(|p| {
            p.is_absolute()
                && p.file_name().is_some_and(|name| name == "vllm")
                && p.metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .collect();
    paths.sort();
    paths.dedup();
    paths
}

pub fn binary(path: &str) -> Result<PathBuf, String> {
    binaries().into_iter().find(|p| p == Path::new(path)).ok_or(
        "本机 vLLM 程序不可用；请重新检测环境，或通过 PHYXI_VLLM_BIN 指定已安装的程序".into(),
    )
}

pub async fn models(port: u16) -> Result<Vec<String>, String> {
    if port < 1024 {
        return Err("请输入本机模型服务的非特权端口".into());
    }
    models_at("127.0.0.1", port).await
}
async fn models_at(host: &str, port: u16) -> Result<Vec<String>, String> {
    let value = model_request(
        host,
        port,
        "/v1/models",
        None,
        Duration::from_secs(4),
        65536,
    )
    .await?;
    let names: Vec<String> = value["data"]
        .as_array()
        .ok_or("服务未返回 OpenAI 兼容模型清单")?
        .iter()
        .filter_map(|v| v["id"].as_str())
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .take(128)
        .map(String::from)
        .collect();
    if names.is_empty() {
        return Err("未检测到已提供服务的模型".into());
    }
    Ok(names)
}

pub async fn completion(c: &Config, request: Value) -> Result<Value, String> {
    let (host, port) = c.model_endpoint();
    let seconds = crate::limits::positive("PHYXI_INFERENCE_CHECK_TIMEOUT_SECONDS", 600)?;
    let bytes = crate::limits::positive("PHYXI_PREVIEW_RESPONSE_BYTES", 8 * 1024 * 1024)? as usize;
    model_request(
        host,
        port,
        "/v1/chat/completions",
        Some(request),
        Duration::from_secs(seconds),
        bytes,
    )
    .await
}

async fn model_request(
    host: &str,
    port: u16,
    path: &str,
    body: Option<Value>,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Value, String> {
    use axum::body::Body;
    let fetch = async {
        let stream = tokio::net::TcpStream::connect((host, port)).await?;
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream)).await?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let mut builder = hyper::Request::builder()
            .uri(path)
            .header("host", format!("{host}:{port}"));
        let body = match body {
            Some(data) => {
                builder = builder
                    .method("POST")
                    .header("content-type", "application/json");
                Body::from(serde_json::to_vec(&data)?)
            }
            None => Body::empty(),
        };
        let response = sender.send_request(builder.body(body)?).await?;
        let status = response.status();
        let bytes = axum::body::to_bytes(Body::new(response.into_body()), max_bytes)
            .await
            .map_err(|e| format!("读取模型响应失败（上限 {max_bytes} 字节）：{e}"))?;
        if !status.is_success() {
            let detail = String::from_utf8_lossy(&bytes)
                .chars()
                .take(1024)
                .collect::<String>();
            return Err(format!("模型服务返回 HTTP {status}：{detail}").into());
        }
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(serde_json::from_slice(&bytes)?)
    };
    tokio::time::timeout(timeout, fetch)
        .await
        .map_err(|_| format!("模型接口 {path} 等待超过 {} 秒", timeout.as_secs()))?
        .map_err(|e| e.to_string())
}

pub async fn model_health(c: &Config) -> Result<(), String> {
    let (host, port) = c.model_endpoint();
    let ids = models_at(host, port).await?;
    check_model(&ids, &c.model_name)
}
fn check_model(ids: &[String], expected: &str) -> Result<(), String> {
    if ids.iter().any(|id| id == expected) {
        return Ok(());
    }
    Err(format!(
        "服务模型名不匹配：期望 {expected}，接口返回 {}",
        ids.join("、")
    ))
}
pub async fn probe(port: u16, expected: &str) -> Result<Value, String> {
    let ids = models(port).await?;
    check_model(&ids, expected)?;
    Ok(json!({"model":expected,"url":format!("http://127.0.0.1:{port}/v1"),"available":true}))
}
pub fn weight_group() -> Result<Option<u32>, String> {
    if !crate::executor::enabled() {
        return Ok(None);
    }
    std::env::var("PHYXI_WEIGHT_READER_GID")
        .ok()
        .map(|s| s.parse().map_err(|_| "模型读取组配置无效".into()))
        .transpose()
}

struct ModelLink(PathBuf);
impl Drop for ModelLink {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

// vLLM's CUDA platform indexes NVML by integer. CUDA's PCI bus order must
// agree for every selected device, or an ordinal could target a different GPU.
fn native_devices(inventory: &str, selected: &[String]) -> Result<String, String> {
    let mut devices = Vec::new();
    for line in inventory.lines() {
        let fields: Vec<_> = line.split(',').map(str::trim).collect();
        let [index, uuid, bus] = fields.as_slice() else {
            return Err("无法解析 GPU 设备清单".into());
        };
        let index = index.parse::<usize>().map_err(|_| "GPU 序号无效")?;
        devices.push((bus.to_ascii_lowercase(), *uuid, index));
    }
    devices.sort_by(|a, b| a.0.cmp(&b.0));
    selected
        .iter()
        .map(|id| {
            let (ordinal, (_, _, index)) = devices
                .iter()
                .enumerate()
                .find(|(_, (_, uuid, _))| *uuid == id)
                .ok_or_else(|| format!("找不到所选 GPU {id}"))?;
            if ordinal != *index {
                return Err(format!(
                    "GPU {id} 的 CUDA 和 NVML 序号不同，无法确认原生 vLLM 分配"
                ));
            }
            Ok(index.to_string())
        })
        .collect::<Result<Vec<_>, String>>()
        .map(|v| v.join(","))
}

pub async fn start(
    r: &Runtime,
    c: &Config,
    id: &str,
    store: Arc<Store>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let startup_timeout = crate::limits::startup()?;
    let binary = binary(&c.native_binary)?;
    let devices = if c.gpu_uuids.is_empty() {
        None
    } else {
        let mut query = Command::new("nvidia-smi");
        query.args(["--query-gpu=index,uuid,pci.bus_id", "--format=csv,noheader"]);
        let inventory = crate::command::execute(query, None, 15).await?;
        Some(native_devices(&inventory, &c.gpu_uuids)?)
    };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", c.port))
        .await
        .map_err(|_| "模型端口被占用")?;
    let unit = format!("phyxi-vllm-{id}.service");
    let privileged = unsafe { libc::geteuid() } == 0;
    let mut model_path = c.model_path.clone();
    let mut model_link = None;
    let mut cmd = if privileged {
        if !cfg!(target_os = "linux") || !crate::executor::enabled() {
            return Err("以 root 运行原生 vLLM 需要 Linux 宿主机执行器".into());
        }
        // The private mount exposes only the chosen directory, even if its parents are private.
        let link = PathBuf::from(format!("/run/phyxi/model-{id}"));
        std::os::unix::fs::symlink(&c.model_path, &link).map_err(|e| e.to_string())?;
        model_link = Some(ModelLink(link.clone()));
        model_path = format!("/run/phyxi-vllm-{id}/model");
        let mut run = Command::new("/usr/bin/systemd-run");
        if weight_group()?.is_some() {
            run.arg("--property=SupplementaryGroups=phyxi-model-read");
        }
        run.arg(format!(
            "--property=BindReadOnlyPaths={}:{}",
            link.display(),
            model_path
        ));
        run.args([
            "--wait",
            "--pipe",
            "--collect",
            "--quiet",
            "--unit",
            &unit,
            "--property=DynamicUser=yes",
            "--property=User=phyxi-vllm",
            "--property=PrivateTmp=yes",
            "--property=NoNewPrivileges=yes",
            "--property=BindsTo=phyxi-executor.service",
            "--property=After=phyxi-executor.service",
            "--property=KillMode=control-group",
            "--property=TimeoutStopSec=15",
            &format!("--property=RuntimeDirectory=phyxi-vllm-{id}"),
            &format!("--setenv=HOME=/run/phyxi-vllm-{id}"),
            "--setenv=USER=phyxi-vllm",
            "--setenv=LOGNAME=phyxi-vllm",
            "--setenv=HF_HUB_OFFLINE=1",
            "--setenv=TRANSFORMERS_OFFLINE=1",
        ]);
        if let Some(devices) = &devices {
            run.args([
                "--setenv=CUDA_DEVICE_ORDER=PCI_BUS_ID",
                &format!("--setenv=CUDA_VISIBLE_DEVICES={devices}"),
            ]);
        } else {
            // systemd-run starts with the manager's environment. Forward host visibility limits.
            for name in [
                "CUDA_VISIBLE_DEVICES",
                "CUDA_DEVICE_ORDER",
                "HIP_VISIBLE_DEVICES",
                "ROCR_VISIBLE_DEVICES",
                "ZE_AFFINITY_MASK",
            ] {
                if std::env::var_os(name).is_some() {
                    run.arg(format!("--setenv={name}"));
                }
            }
        }
        run.arg("--").arg(&binary);
        run
    } else {
        use std::os::unix::fs::DirBuilderExt;
        let home = r.data.join("vllm-home");
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&home)
            .map_err(|e| format!("无法创建 vLLM 工作目录：{e}"))?;
        let mut cmd = Command::new(&binary);
        cmd.env("HOME", home.canonicalize().map_err(|e| e.to_string())?)
            .env("USER", "phyxi-vllm")
            .env("LOGNAME", "phyxi-vllm");
        if let Some(devices) = &devices {
            cmd.env("CUDA_DEVICE_ORDER", "PCI_BUS_ID")
                .env("CUDA_VISIBLE_DEVICES", devices);
        }
        cmd.env("HF_HUB_OFFLINE", "1")
            .env("TRANSFORMERS_OFFLINE", "1");
        cmd
    };
    cmd.args(crate::vllm::serve_args(c, &model_path, "127.0.0.1", c.port));
    let log = r.data.join("local-model.log");
    let file = std::fs::File::create(&log).map_err(|e| e.to_string())?;
    drop(listener);
    let mut registration = r.local.lock().await;
    let mut child = cmd
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(file.try_clone().map_err(|e| e.to_string())?)
        .stderr(file)
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动本机 vLLM（{}）：{e}", c.native_binary))?;
    let group = child.id().ok_or("模型进程缺少 PID")?;
    let owner = match crate::native_owner::NativeOwner::record(
        &r.data,
        id,
        group,
        c.port,
        privileged.then_some(unit.clone()),
    ) {
        Ok(owner) => owner,
        Err(error) => {
            if privileged {
                let mut stop = Command::new("/usr/bin/systemctl");
                stop.args(["stop", "--", &unit]);
                let _ = crate::command::execute(stop, None, 30).await;
            }
            // This child has not been reaped, so the group ID still belongs to this launch.
            unsafe {
                libc::kill(-(group as i32), libc::SIGKILL);
            }
            let _ = child.kill().await;
            return Err(format!("无法保存实例归属：{error}"));
        }
    };
    *registration = Some(Managed {
        child,
        job: id.into(),
        config: c.clone(),
        log,
        native: Some(owner),
        ready: false,
    });
    drop(registration);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(startup_timeout);
    let mut last_probe = String::from("等待模型接口");
    let error = loop {
        if cancel.load(Ordering::SeqCst) {
            break "任务已取消".to_string();
        }
        if tokio::time::Instant::now() >= deadline {
            break format!("原生 vLLM 启动超时：{last_probe}");
        }
        {
            let mut local = r.local.lock().await;
            let managed = local.as_mut().ok_or("实例已结束")?;
            if let Some(exit) = managed.child.try_wait().map_err(|e| e.to_string())? {
                break format!("本机 vLLM 已退出（{exit}），最后探测：{last_probe}");
            }
        }
        match probe(c.port, &c.model_name).await {
            Ok(_) => {
                let mut local = r.local.lock().await;
                local.as_mut().ok_or("实例已结束")?.ready = true;
                drop(model_link);
                store.event(id, "原生 vLLM 接口已返回所选模型")?;
                return Ok(());
            }
            Err(reason) if reason != last_probe => {
                last_probe = reason;
                if let Err(error) =
                    store.update(id, "running", &format!("等待本机 vLLM：{last_probe}"))
                {
                    break error;
                }
            }
            Err(_) => {}
        }
        tokio::time::sleep(Duration::from_millis(750)).await;
    };
    let mut local = r.local.lock().await;
    if let Some(p) = local.as_mut() {
        if let Ok(log) = p.logs() {
            let tail = log
                .lines()
                .rev()
                .take(12)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            if !tail.is_empty() {
                let _ = store.event(id, &tail);
            }
        }
        p.stop().await.map_err(|e| format!("{error}；{e}"))?;
    }
    crate::native_owner::NativeOwner::clear(&r.data)?;
    *local = None;
    Err(error)
}
