//! Read-only NVIDIA process accounting for a single model instance.
use crate::command::execute;
use std::collections::HashSet;
use tokio::process::Command;
pub async fn compute_processes(devices: &[String]) -> Result<HashSet<i32>, String> {
    if devices.is_empty() {
        return Ok(HashSet::new());
    }
    let mut cmd = Command::new("nvidia-smi");
    cmd.args([
        "--query-compute-apps=gpu_uuid,pid",
        "--format=csv,noheader,nounits",
    ]);
    let raw = execute(cmd, None, 3).await?;
    if raw.len() >= 65536 {
        return Err("GPU 进程清单过长".into());
    }
    let mut pids = HashSet::new();
    for row in raw.lines().filter(|s| !s.trim().is_empty()) {
        let (uuid, pid) = row.split_once(',').ok_or("无法解析 GPU 进程清单")?;
        if devices.iter().any(|d| d == uuid.trim()) {
            let pid: i32 = pid.trim().parse().map_err(|_| "GPU 进程号不可见")?;
            if pid <= 0 {
                return Err("GPU 进程号无效".into());
            }
            pids.insert(pid);
        }
    }
    Ok(pids)
}
pub async fn container_pids(devices: &[String], list: &str) -> Result<HashSet<i32>, String> {
    if list.len() >= 65536 {
        return Err("容器进程清单过长".into());
    }
    let members = list
        .lines()
        .skip(1)
        .map(|line| line.trim().parse::<i32>().map_err(|e| e.to_string()))
        .collect::<Result<HashSet<_>, _>>()?;
    Ok(compute_processes(devices)
        .await?
        .intersection(&members)
        .copied()
        .collect())
}
pub async fn release_evidence(devices: &[String], before: Result<HashSet<i32>, String>) -> String {
    if devices.is_empty() {
        return "实例进程组已退出".into();
    }
    let Ok(owned) = before else {
        return "进程已退出；无法读取 GPU 进程清单，显存释放未核实".into();
    };
    for _ in 0..6 {
        let Ok(current) = compute_processes(devices).await else {
            return "进程已退出；停止后的 GPU 进程清单不可读，显存释放未核实".into();
        };
        if current.is_empty() {
            return "进程已退出；所选 GPU 已无计算进程".into();
        }
        if !owned.is_empty() && current.is_disjoint(&owned) {
            return "进程已退出；已识别的实例 GPU 进程均已释放显存".into();
        }
        if owned.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    "进程已退出；仍有 GPU 占用，无法确认本实例显存全部释放".into()
}
