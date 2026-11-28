//! Child handles, never persisted PIDs: only the creating process may signal them.
use crate::{command::execute, config::Config, runtime::Runtime, store::Store};
use serde_json::{json, Value};
use std::{
    fs::{File, OpenOptions},
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::process::{Child, Command};

pub(crate) fn log_tail(path: &std::path::Path) -> std::io::Result<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = File::open(path)?;
    let end = file.metadata()?.len();
    let start = end.saturating_sub(65536);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(end - start).read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub struct Managed {
    pub native: Option<crate::native_owner::NativeOwner>,
    pub ready: bool,
    pub child: Child,
    pub config: Config,
    pub job: String,
    pub log: PathBuf,
}
impl Managed {
    pub fn status(&mut self) -> Result<Value, String> {
        let exit = self.child.try_wait().map_err(|e| e.to_string())?;
        let state = if exit.is_some() {
            if self
                .native
                .as_ref()
                .is_some_and(|owner| owner.group_present())
            {
                "residual"
            } else {
                "exited"
            }
        } else if self.ready {
            "running"
        } else {
            "starting"
        };
        Ok(
            json!({"state":state,"engine":self.config.engine,"job":self.job,"model":self.config.model_name}),
        )
    }
    pub fn logs(&self) -> Result<String, String> {
        log_tail(&self.log).map_err(|e| e.to_string())
    }
    pub async fn stop(&mut self) -> Result<String, String> {
        let Some(owner) = &self.native else {
            if self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
                self.child.kill().await.map_err(|e| e.to_string())?;
            }
            return Ok("进程已退出".into());
        };
        let gpu_pids = owner.gpu_pids(&self.config.gpu_uuids).await;
        if let Some(unit) = &owner.unit {
            if self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
                let mut cmd = Command::new("/usr/bin/systemctl");
                cmd.args(["stop", unit]);
                execute(cmd, None, 30).await?;
            }
        } else if self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
            // An unreaped child pins its PID. Never signal a group from a saved record.
            if unsafe { libc::kill(-owner.group, libc::SIGKILL) } != 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() != Some(libc::ESRCH) {
                    return Err(err.to_string());
                }
            }
        }
        tokio::time::timeout(Duration::from_secs(30), self.child.wait())
            .await
            .map_err(|_| "等待模型主进程退出超时")?
            .map_err(|e| e.to_string())?;
        for _ in 0..20 {
            if !owner.workload_present().await {
                return Ok(crate::gpu_processes::release_evidence(
                    &self.config.gpu_uuids,
                    gpu_pids,
                )
                .await);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Err("主进程已退出，仍检测到实例进程组，停止结果待核实".into())
    }
}
pub fn cpu_binary() -> Result<PathBuf, String> {
    use std::os::unix::fs::PermissionsExt;
    let binary = PathBuf::from(
        std::env::var("PHYXI_LLAMA_SERVER")
            .map_err(|_| "本地 CPU 后端需配置 PHYXI_LLAMA_SERVER")?,
    );
    if !binary.is_absolute()
        || !binary
            .metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    {
        return Err("llama-server 必须是可执行文件的绝对路径".into());
    }
    Ok(binary)
}

pub async fn start_local(
    r: &Runtime,
    c: &Config,
    id: &str,
    store: Arc<Store>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let binary = cpu_binary()?;
    store.update(id, "running", "启动 CPU 小模型（2 线程、单并发、无 GPU）")?;
    let log = r.data.join("local-model.log");
    let f = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&log)
        .map_err(|e| e.to_string())?;
    let child = Command::new(binary)
        .args([
            "--model",
            &c.model_path,
            "--alias",
            &c.model_name,
            "--host",
            "127.0.0.1",
            "--port",
            &c.port.to_string(),
            "--ctx-size",
            &c.max_model_len.to_string(),
            "--parallel",
            "1",
            "--threads",
            "2",
            "--threads-batch",
            "2",
            "--n-gpu-layers",
            "0",
            "--metrics",
            "--no-webui",
            "--log-disable",
        ])
        .stdin(Stdio::null())
        .stdout(f.try_clone().map_err(|e| e.to_string())?)
        .stderr(f)
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    *r.local.lock().await = Some(Managed {
        native: None,
        ready: true,
        child,
        config: c.clone(),
        job: id.into(),
        log,
    });
    for _ in 0..60 {
        if cancel.load(Ordering::SeqCst) {
            return Err("任务已取消".into());
        }
        if r.local
            .lock()
            .await
            .as_mut()
            .ok_or("本地模型被停止")?
            .status()?["state"]
            != "running"
        {
            return Err("CPU 模型启动失败，请查看日志".into());
        }
        let mut cmd = Command::new("curl");
        cmd.args([
            "--silent",
            "--show-error",
            "--fail",
            "--noproxy",
            "*",
            "--max-time",
            "2",
            &format!("http://127.0.0.1:{}/health", c.port),
        ]);
        if execute(cmd, None, 4).await.is_ok() {
            store.event(id, "CPU 模型健康；请继续执行接口验收")?;
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err("CPU 模型健康检查超时".into())
}
