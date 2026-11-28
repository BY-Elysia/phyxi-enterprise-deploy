//! Lifecycle of the console-owned Nginx gateway.
use crate::{command::execute, gateway::Gateway, runtime::Runtime, store::Store};
use serde_json::{json, Value};
use std::{
    fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tokio::process::Command;
const GATEWAY: &str = "phyxi-managed-gateway";
const OWNER: &str = "io.phyxi.console.owner";
pub fn enabled() -> bool {
    std::env::var("PHYXI_MANAGED_SERVICES").as_deref() == Ok("1")
}
async fn docker(r: &Runtime, args: &[String]) -> Result<String, String> {
    execute(crate::docker::command(&r.docker_host, args), None, 30).await
}
async fn inspect(r: &Runtime) -> Result<Option<Value>, String> {
    let names = docker(
        r,
        &[
            "container".into(),
            "ls".into(),
            "-a".into(),
            "--format".into(),
            "{{.Names}}".into(),
        ],
    )
    .await?;
    if !names.lines().any(|s| s == GATEWAY) {
        return Ok(None);
    }
    let rows: Value = serde_json::from_str(&docker(r, &["inspect".into(), GATEWAY.into()]).await?)
        .map_err(|e| e.to_string())?;
    let v = rows[0].clone();
    let mount = r.data.join("gateway");
    if v["Config"]["Labels"][OWNER] != r.owner
        || v["Config"]["Labels"]["io.phyxi.role"] != "gateway"
        || v["HostConfig"]["NetworkMode"] != "host"
        || !v["Mounts"].as_array().is_some_and(|ms| {
            ms.iter().any(|m| {
                m["Source"].as_str() == mount.to_str()
                    && m["Destination"].as_str() == mount.to_str()
            })
        })
    {
        return Err(format!("拒绝操作不属于当前控制台的容器：{GATEWAY}"));
    }
    Ok(Some(v))
}
pub async fn status(r: &Runtime) -> Result<Value, String> {
    if !enabled() {
        return Ok(json!({"managed":false}));
    }
    let mut gateway = json!({"name":"Nginx 网关","container":GATEWAY});
    match inspect(r).await {
        Ok(Some(v)) => gateway["state"] = v["State"]["Status"].clone(),
        Ok(None) => gateway["state"] = json!("absent"),
        Err(error) => {
            gateway["state"] = json!("unknown");
            gateway["detail"] = json!(error);
        }
    }
    Ok(
        json!({"managed":true,"components":[gateway],"gateway_image":crate::image_sources::load(&r.data)?.gateway_image}),
    )
}
pub async fn managed_gateway(g: &Gateway) -> Result<Option<Value>, String> {
    let data = g.dir.parent().ok_or("状态目录无效")?.to_path_buf();
    let owner = fs::read_to_string(data.join("owner")).map_err(|e| e.to_string())?;
    let r = Runtime::new(owner.trim().into(), crate::docker::host(), data);
    inspect(&r).await
}
pub async fn run(
    r: &Runtime,
    g: &Gateway,
    start: bool,
    id: &str,
    store: Arc<Store>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    if !enabled() {
        return Err("请使用单控制台安装模式；现有外部 Compose 组件不会被接管".into());
    }
    let gateway = inspect(r).await?;
    if !start {
        if g.running().await? {
            return Err("请先在网关页停止业务入口，再停止接入组件".into());
        }
        if let Some(container) = gateway {
            let id = container["Id"].as_str().ok_or("网关容器缺少 ID")?;
            docker(r, &["stop".into(), id.into()]).await?;
        }
        return Ok(());
    }
    let gateway_reference = crate::image_sources::load(&r.data)?.gateway_image;
    if gateway.is_none() && r.local_image(&gateway_reference).await.is_err() {
        store.update(id, "running", "下载 Nginx 镜像")?;
        crate::image_sources::pull(r, &gateway_reference, id, store.clone(), cancel.clone())
            .await?;
    }
    let gateway_image = if gateway.is_none() {
        r.local_image(&gateway_reference).await?["Id"]
            .as_str()
            .ok_or("Nginx 镜像缺少 ID")?
            .to_owned()
    } else {
        String::new()
    };
    if cancel.load(Ordering::SeqCst) {
        return Err("任务已取消".into());
    }
    use std::os::unix::fs::PermissionsExt;
    fs::create_dir_all(&g.dir).map_err(|e| e.to_string())?;
    fs::set_permissions(&g.dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    let management = g.dir.join("management.conf");
    if !management.exists() {
        fs::write(&management, "").map_err(|e| e.to_string())?;
    }
    let config = g.dir.join("nginx.conf");
    if !config.exists() {
        fs::write(&config, crate::gateway_container::bootstrap(&g.dir)?)
            .map_err(|e| e.to_string())?;
    }
    store.update(id, "running", "启动 Nginx 网关")?;
    if let Some(container) = gateway {
        let id = container["Id"].as_str().ok_or("网关容器缺少 ID")?;
        docker(r, &["start".into(), id.into()]).await?;
    } else {
        let mount = &g.dir;
        let args = vec![
            "run".into(),
            "-d".into(),
            "--name".into(),
            GATEWAY.into(),
            "--restart".into(),
            "unless-stopped".into(),
            "--network".into(),
            "host".into(),
            "--label".into(),
            format!("{OWNER}={}", r.owner),
            "--label".into(),
            "io.phyxi.role=gateway".into(),
            "--log-opt".into(),
            "max-size=10m".into(),
            "--log-opt".into(),
            "max-file=3".into(),
            "-v".into(),
            format!("{}:{}", mount.display(), mount.display()),
            "--entrypoint".into(),
            "nginx".into(),
            gateway_image,
            "-p".into(),
            g.dir.display().to_string(),
            "-c".into(),
            config.display().to_string(),
            "-g".into(),
            "daemon off;".into(),
        ];
        docker(r, &args).await?;
    }
    for _ in 0..30 {
        let mut probe = Command::new("curl");
        probe.args([
            "--noproxy",
            "*",
            "--fail",
            "--silent",
            "--max-time",
            "1",
            "http://127.0.0.1:18765/health",
        ]);
        if execute(probe, None, 2).await.is_ok()
            && inspect(r)
                .await?
                .is_some_and(|v| v["State"]["Running"] == true)
        {
            store.event(id, "接入组件已就绪；业务入口仍需配置证书并显式启动")?;
            return Ok(());
        }
        if cancel.load(Ordering::SeqCst) {
            return Err("任务已取消".into());
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    Err("接入组件未通过健康检查；请查看组件日志后重试，已创建组件会保留".into())
}

/// Publish the optional administrator HTTPS entry without making it a bootstrap dependency.
pub async fn management(
    r: &Runtime,
    g: &Gateway,
    c: &crate::gateway::GatewayConfig,
    start: bool,
) -> Result<(), String> {
    if !enabled() {
        return Err("此入口仅用于单控制台安装模式".into());
    }
    if inspect(r)
        .await?
        .is_none_or(|v| v["State"]["Running"] != true)
    {
        return Err("请先部署接入组件".into());
    }
    c.validate()?;
    let mut contents = vec![];
    if start {
        if c.tls_mode != "enterprise" {
            return Err(
                "控制台 HTTPS 入口需要上传有效的 CA 签发证书，初始测试请继续使用 SSH 隧道".into(),
            );
        }
        g.validate_certificates(c).await?;
        for (source, dest) in [
            (&c.cert_file, "admin.pem"),
            (&c.key_file, "admin.key"),
            (&c.ca_file, "admin-ca.pem"),
        ] {
            contents.push((
                g.dir.join(dest),
                fs::read(source).map_err(|e| e.to_string())?,
            ));
        }
    }
    let path = g.dir.join("management.conf");
    let generation = uuid::Uuid::new_v4().to_string();
    let text = if start {
        let control_port: u16 = std::env::var("PHYXI_PORT")
            .unwrap_or("8765".into())
            .parse()
            .map_err(|_| "控制台端口无效")?;
        let allow = c
            .allowed_cidrs
            .iter()
            .map(|v| format!("allow {v};"))
            .collect::<Vec<_>>()
            .join("\n");
        format!("server {{ listen {}:8443 ssl; server_name {}; ssl_certificate \"{}/admin.pem\"; ssl_certificate_key \"{}/admin.key\"; ssl_protocols TLSv1.2 TLSv1.3; {allow} deny all; access_log off; client_max_body_size 220k; location = /_phyxi/ready {{ allow 127.0.0.1; deny all; return 200 '{generation}'; }} location / {{ proxy_pass http://127.0.0.1:{control_port}; proxy_set_header Host $http_host; proxy_set_header X-Forwarded-Proto https; proxy_set_header X-Phyxi-Client-IP $remote_addr; proxy_cookie_flags phyxi_session secure httponly samesite=strict; proxy_read_timeout 60s; }} }}",c.bind_ip,c.domain,g.dir.display(),g.dir.display())
    } else {
        String::new()
    };
    contents.push((path, text.into_bytes()));
    let originals = contents
        .iter()
        .map(|(p, _)| {
            Ok((
                p.clone(),
                match fs::read(p) {
                    Ok(v) => Some(v),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    Err(e) => return Err(e.to_string()),
                },
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let result = async {
        for (p, bytes) in &contents {
            let mut f = fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(p)
                .map_err(|e| e.to_string())?;
            f.write_all(bytes).map_err(|e| e.to_string())?;
        }
        let config = fs::read_to_string(g.dir.join("nginx.conf")).map_err(|e| e.to_string())?;
        crate::gateway_container::apply(g, &config).await?;
        if start {
            let address = if c.bind_ip == "0.0.0.0" {
                "127.0.0.1"
            } else {
                &c.bind_ip
            };
            for _ in 0..20 {
                let mut cmd = Command::new("curl");
                cmd.args([
                    "--noproxy",
                    "*",
                    "--fail",
                    "--silent",
                    "--max-time",
                    "2",
                    "--cacert",
                ])
                .arg(g.dir.join("admin-ca.pem"))
                .args([
                    "--resolve",
                    &format!("{}:8443:{address}", c.domain),
                    &format!("https://{}:8443/_phyxi/ready", c.domain),
                ]);
                if execute(cmd, None, 3).await.is_ok_and(|s| s == generation) {
                    return Ok(());
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            return Err("控制台 HTTPS 入口未加载新配置，已尝试恢复旧入口".into());
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        for (p, old) in originals {
            match old {
                Some(b) => fs::write(p, b).map_err(|e| e.to_string())?,
                None => {
                    let _ = fs::remove_file(p);
                }
            }
        }
    }
    if let Err(original_error) = &result {
        let config = fs::read_to_string(g.dir.join("nginx.conf")).map_err(|e| e.to_string())?;
        if let Err(error) = crate::gateway_container::apply(g, &config).await {
            return Err(format!("{}；恢复旧入口失败：{error}", original_error));
        }
    }
    result
}
