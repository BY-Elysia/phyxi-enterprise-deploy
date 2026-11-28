//! One orchestrator, distinct model, host, gateway and acceptance responsibilities.
use crate::{
    command::execute,
    config::Config,
    gateway::{Gateway, GatewayConfig},
    runtime::Runtime,
    store::Store,
    verification,
};
use serde_json::{json, Value};
use std::sync::{atomic::AtomicBool, Arc};
use tokio::process::Command;
pub const ACTIONS: &[&str] = &[
    "management_start",
    "management_stop",
    "services_start",
    "services_stop",
    "download",
    "pull_image",
    "start",
    "redeploy",
    "restore",
    "stop",
    "prepare",
    "repair_toolkit",
    "verify_gpu",
    "certificate",
    "gateway_start",
    "gateway_apply",
    "gateway_stop",
    "verify",
    "publish",
];
pub fn gateway_config(store: &Store) -> Result<GatewayConfig, String> {
    let v = store.setting("gateway_config")?;
    if v.is_null() {
        Ok(GatewayConfig::default())
    } else {
        serde_json::from_value(v).map_err(|e| e.to_string())
    }
}
pub async fn model_gateway(gateway: &Gateway, store: &Store) -> Result<bool, String> {
    Ok(gateway.running().await?
        && store.setting("active_gateway")?["data"]["deployment"].as_str() != Some(""))
}
pub async fn active_config(runtime: &Runtime, store: &Store) -> Result<Config, String> {
    let status = runtime.status().await?;
    if status["state"] != "running" {
        return Err("没有运行中的模型".into());
    }
    let id = status["job"].as_str().ok_or("缺少模型配置归属")?;
    store.job_config(id)
}
pub async fn run(
    runtime: &Runtime,
    gateway: &Gateway,
    action: &str,
    snapshot: (&Config, &GatewayConfig),
    id: &str,
    store: Arc<Store>,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    let (c, g) = snapshot;
    store.set_setting(
        &format!("task-context:{id}"),
        &json!({"gateway":g,"model":c}),
    )?;
    store.update(id, "running", action)?;
    match action {
        "management_start" | "management_stop" => {
            crate::services::management(runtime, gateway, g, action == "management_start").await
        }
        "services_start" | "services_stop" => {
            crate::services::run(
                runtime,
                gateway,
                action == "services_start",
                id,
                store,
                cancel,
            )
            .await
        }
        "download" => {
            if runtime
                .status()
                .await
                .ok()
                .is_some_and(|s| s["state"] == "running")
            {
                return Err("请先停止运行模型，再准备权重".into());
            }
            crate::artifacts::download(&runtime.data, c, id, store, cancel).await
        }
        "pull_image" => {
            crate::image_sources::pull(runtime, &c.image, id, store, cancel.clone()).await?;
            if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("任务已取消".into());
            }
            Ok(())
        }
        "start" => runtime.start(c, id, store, cancel).await,
        "stop" => {
            if model_gateway(gateway,&store).await? {
                return Err("网关正在提供服务，请先停止网关再停止模型".into());
            }
            return runtime.stop(id,store).await;
        }
        "verify_gpu" => crate::host_setup::verify(runtime, id, store).await,
        "prepare" | "repair_toolkit" if crate::executor::enabled() => {
            let mut cmd = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
            cmd.args([
                "--prepare-toolkit",
                if action == "prepare" {
                    "install"
                } else {
                    "repair"
                },
            ]);
            execute(cmd, Some((store, id.into())), 1800).await?;
            Ok(())
        }
        "prepare" | "repair_toolkit" => {
            Err("宿主机安装需要连接受控执行器；不会在控制台容器内安装。".into())
        }
        "redeploy"=>redeploy(runtime,gateway,c,id,store,cancel).await,
        "restore"=>{
            let composition=store.setting(&format!("composition:{id}"))?;
            let key=composition["id"].as_str().ok_or("请选择要恢复的部署")?;
            let recovery=store.setting(&format!("restore:{key}"))?;
            restore(runtime,gateway,&recovery,id,store,cancel).await
        }
        "certificate" => {
            if gateway.running().await? {
                return Err("请先停止网关，再更换证书".into());
            }
            gateway.certificates(g).await?;
            store.event(id, "证书已验证并保存，私钥不会通过页面返回")
        }
        "gateway_start" => {
            let active = if store.setting(&format!("composition:{id}"))?["data"]["deployment"] == "" {None} else {Some(active_config(runtime,&store).await?)};
            gateway.prepare_start_certificates(g).await?;
            gateway.start(g, active.as_ref()).await?;
            store.event(id, "网关启动，下一步执行接口验收")
        }
        "gateway_apply" => {
            let active = if store.setting(&format!("composition:{id}"))?["data"]["deployment"] == "" {None} else {Some(active_config(runtime,&store).await?)};
            gateway.apply_config(g, active.as_ref()).await?;
            store.event(id, "网关配置与证书已校验并在线应用，已有连接允许完成")
        }
        "gateway_stop" => gateway.stop().await,
        "verify" | "publish" => {
            let active = active_config(runtime, &store).await?;
            if *c != active {
                return Err("草稿配置与运行实例不一致，禁止验收/发布；恢复配置或重新部署".into());
            }
            let via_gateway = model_gateway(gateway,&store).await?;
            if action == "publish" && !via_gateway {
                return Err("发布需要启动网关，并通过网关重新验收".into());
            }
            if via_gateway {
                gateway.matches(g, &active).await?;
            }
            store.event(
                id,
                "检查模型名、真实生成、SSE；网关模式额外检查匿名请求被拒绝",
            )?;
            let verification = verification::verify(
                &runtime.data,
                &active,
                if via_gateway {
                    Some((gateway, g))
                } else {
                    None
                },
            )
            .await;
            let error=verification.as_ref().err().cloned();
            let report=verification.unwrap_or_else(|failure|json!({"passed":false,"error":failure,"via_gateway":via_gateway,"model_config":active}));
            if cancel.load(std::sync::atomic::Ordering::SeqCst) {return Err("任务已取消".into());}
            store.set_setting("last_verification", &report)?;
            store.set_setting(&format!("verification:{id}"), &report)?;
            if let Some(job)=runtime.status().await?["job"].as_str() {
                let snapshot=store.setting(&format!("composition:{job}"))?;
                store.set_setting(&format!("verified-deployment:{}",crate::workspace_release::fingerprint(&snapshot)),&report)?;
            }
            if let Some(error)=error{return Err(error)}
            store.event(id, &report.to_string())?;
            if action == "publish" {
                let export = gateway.export(g, &active)?;
                let mut releases = store
                    .setting("releases")?
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                releases.insert(0,json!({"id":id,"created_unix":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_secs(),"model":active,"gateway":g,"composition":store.setting(&format!("composition:{id}"))?,"report":report,"export_directory":export}));
                releases.truncate(20);
                store.set_setting("releases", &Value::Array(releases))?;
                store.event(id, "发布记录与工作站材料已保存；令牌仅保存在服务器受控目录")?;
            }
            Ok(())
        }
        _ => Err("未知任务".into()),
    }.map(|()|"执行完成".into())
}

async fn verify_gateway_model(
    runtime: &Runtime,
    gateway: &Gateway,
    model: &Config,
    config: &GatewayConfig,
) -> Result<(), String> {
    let (status, body) = verification::request(
        &runtime.data,
        model,
        Some((gateway, config)),
        "/v1/models",
        None,
        true,
    )
    .await?;
    let data: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    if status != 200
        || !data["data"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|v| v["id"] == model.model_name))
    {
        return Err("网关未返回预期的模型".into());
    }
    Ok(())
}

async fn restore(
    runtime: &Runtime,
    gateway: &Gateway,
    recovery: &Value,
    id: &str,
    store: Arc<Store>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    if runtime.status().await?["state"] != "absent" || model_gateway(gateway, &store).await? {
        return Err("请核对并停止当前实例与网关后再恢复".into());
    }
    let model: Config =
        serde_json::from_value(recovery["model"].clone()).map_err(|e| e.to_string())?;
    runtime.start(&model, id, store.clone(), cancel).await?;
    crate::native_inference::model_health(&model).await?;
    if !recovery["gateway"].is_null() {
        let config: GatewayConfig =
            serde_json::from_value(recovery["gateway"].clone()).map_err(|e| e.to_string())?;
        gateway.start(&config, Some(&model)).await?;
        store.set_setting("active_gateway", &recovery["active_gateway"])?;
        verify_gateway_model(runtime, gateway, &model, &config).await?;
    }
    Ok(())
}

async fn redeploy(
    runtime: &Runtime,
    gateway: &Gateway,
    c: &Config,
    id: &str,
    store: Arc<Store>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let previous = active_config(runtime, &store).await?;
    let mut snapshot = store.setting("active_gateway")?;
    let gateway_config = if model_gateway(gateway, &store).await? {
        let profile: crate::catalog::Gateway = serde_json::from_value(snapshot["data"].clone())
            .map_err(|_| "缺少运行网关快照，拒绝自动停用")?;
        let mut config = profile.config;
        config.workspace_scope = snapshot["id"].as_str().ok_or("缺少网关归属")?.into();
        gateway.matches(&config, &previous).await?;
        Some(config)
    } else {
        None
    };
    runtime.preflight(c, store.clone()).await?;
    crate::limits::startup()?;
    let added: Vec<_> = c
        .gpu_uuids
        .iter()
        .filter(|gpu| !previous.gpu_uuids.contains(gpu))
        .cloned()
        .collect();
    if !added.is_empty() {
        runtime.idle(&added).await?;
    }
    if cancel.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("任务已取消".into());
    }
    if c.port != previous.port {
        tokio::net::TcpListener::bind(("127.0.0.1", c.port))
            .await
            .map_err(|e| format!("新模型端口不可用：{e}"))?;
    }
    let old_state = runtime.status().await?;
    let old_job = old_state["job"].as_str().ok_or("缺少旧实例归属")?;
    let old_composition = store.setting(&format!("composition:{old_job}"))?;
    let recovery = json!({"model":previous,"gateway":gateway_config,"active_gateway":snapshot,"composition":old_composition});
    store.set_setting(&format!("redeploy_previous:{id}"), &recovery)?;
    if let Some(deployment) = old_composition["id"].as_str() {
        store.set_setting(&format!("restore:{deployment}"), &recovery)?;
    }
    if gateway_config.is_some() {
        gateway.stop().await?;
        store.set_setting("active_gateway", &Value::Null)?;
    }
    let evidence = match runtime.stop(id, store.clone()).await {
        Ok(value) => value,
        Err(error) => {
            if let Some(config) = &gateway_config {
                let state = runtime.status().await?;
                if state["state"] == "running" && state["job"] == old_job {
                    gateway
                        .start(config, Some(&previous))
                        .await
                        .map_err(|e| format!("旧实例停止失败：{error}；恢复原网关失败：{e}"))?;
                    store.set_setting("active_gateway", &snapshot)?;
                }
            }
            return Err(error);
        }
    };
    store.event(id, &evidence)?;
    store.event(
        id,
        "旧实例已停止；开始按冻结快照重新部署，失败时不会假称旧实例仍可用",
    )?;
    let mut new_gateway_started = false;
    let activation = async {
        runtime.start(c, id, store.clone(), cancel.clone()).await?;
        crate::native_inference::model_health(c).await?;
        if let Some(config) = &gateway_config {
            gateway.start(config, Some(c)).await?;
            new_gateway_started = true;
            verify_gateway_model(runtime, gateway, c, config).await?;
            snapshot["dependencies"]["deployment"] = store.setting(&format!("composition:{id}"))?;
            store.set_setting("active_gateway", &snapshot)?;
        }
        Ok::<(), String>(())
    }
    .await;
    if let Err(failure) = activation {
        store.event(id, &format!("新版本启动失败：{failure}。正在恢复旧版本"))?;
        let state = runtime.status().await?;
        if new_gateway_started {
            gateway.stop().await?;
            store.set_setting("active_gateway", &Value::Null)?;
        }
        if state["job"] == id {
            runtime.stop(id, store.clone()).await?;
        }
        let retry = uuid::Uuid::new_v4().to_string();
        store.create(&retry, "restore", &previous)?;
        store.set_setting(&format!("composition:{retry}"), &old_composition)?;
        let result = restore(
            runtime,
            gateway,
            &recovery,
            &retry,
            store.clone(),
            Arc::new(AtomicBool::new(false)),
        )
        .await;
        let (status, detail) = match result {
            Ok(()) => ("succeeded", "已恢复旧版本并验证模型接口".into()),
            Err(e) => ("failed", format!("恢复失败：{e}")),
        };
        store.update(&retry, status, &detail)?;
        return Err(format!("{failure}；{detail}"));
    }
    Ok(())
}
