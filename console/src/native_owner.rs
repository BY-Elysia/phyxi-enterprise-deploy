//! Persistent observation of a native launch. Only a live Child authorizes signals.
use crate::command::execute;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::ErrorKind, path::Path};
use tokio::process::Command;

#[derive(Serialize, Deserialize)]
pub struct NativeOwner {
    pub job: String,
    pub group: i32,
    pub unit: Option<String>,
    boot: Option<String>,
    pub port: u16,
}
const FILE: &str = "native-instance.json";
fn boot_id() -> Option<String> {
    fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()
}
impl NativeOwner {
    pub fn record(
        data: &Path,
        job: &str,
        group: u32,
        port: u16,
        unit: Option<String>,
    ) -> Result<Self, String> {
        let owner = Self {
            job: job.into(),
            group: i32::try_from(group).map_err(|e| e.to_string())?,
            unit,
            boot: boot_id(),
            port,
        };
        let tmp = data.join("native-instance.tmp");
        fs::write(&tmp, serde_json::to_vec(&owner).map_err(|e| e.to_string())?)
            .and_then(|_| fs::rename(tmp, data.join(FILE)))
            .map_err(|e| e.to_string())?;
        Ok(owner)
    }
    pub fn clear(data: &Path) -> Result<(), String> {
        match fs::remove_file(data.join(FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
    pub fn group_present(&self) -> bool {
        // Signal zero observes existence, including a group we have no permission to signal.
        self.group > 0
            && (unsafe { libc::kill(-self.group, 0) } == 0
                || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH))
    }
    pub async fn recovered(data: &Path) -> Result<Option<Value>, String> {
        let bytes = match fs::read(data.join(FILE)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let owner: Self =
            serde_json::from_slice(&bytes).map_err(|e| format!("无法核对上次本机实例：{e}"))?;
        if owner.group <= 0 {
            return Err("本机实例进程组记录无效".into());
        }
        let rebooted = owner
            .boot
            .as_ref()
            .zip(boot_id().as_ref())
            .is_some_and(|(old, new)| old != new);
        if !rebooted
            && (owner.workload_present().await
                || tokio::net::TcpListener::bind(("127.0.0.1", owner.port))
                    .await
                    .is_err())
        {
            return Ok(Some(
                json!({"state":"unconfirmed","job":owner.job,"detail":"上次记录的进程、服务或端口仍在使用，无法确认归属，请核对任务日志。"}),
            ));
        }
        Self::clear(data)?;
        Ok(None)
    }
    pub async fn workload_present(&self) -> bool {
        if self.group_present() {
            return true;
        }
        let Some(unit) = &self.unit else { return false };
        let mut cmd = Command::new("/usr/bin/systemctl");
        cmd.args(["show", "--property=ActiveState", "--value", "--", unit]);
        !matches!(execute(cmd,None,3).await.as_deref(),Ok(s) if matches!(s.trim(),"inactive"|"failed"))
    }
    fn owns_pid(&self, pid: i32) -> bool {
        if let Some(unit) = &self.unit {
            return fs::read_to_string(format!("/proc/{pid}/cgroup"))
                .is_ok_and(|raw| raw.lines().any(|line| line.ends_with(&format!("/{unit}"))));
        }
        unsafe { libc::getpgid(pid) == self.group }
    }
    pub async fn gpu_pids(&self, devices: &[String]) -> Result<HashSet<i32>, String> {
        let rows = crate::gpu_processes::compute_processes(devices).await?;
        Ok(rows.into_iter().filter(|pid| self.owns_pid(*pid)).collect())
    }
}
