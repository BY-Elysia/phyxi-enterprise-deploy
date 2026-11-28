use crate::{catalog, App, Error, Result};
use axum::http::StatusCode;
use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

pub(crate) async fn workspace_export(
    State(a): State<App>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    if let Some((revision, c)) = a.store.release(&id)? {
        let mut v = crate::workspace_release::client(&c);
        v["revision"] = revision.into();
        return Ok(Json(v));
    }
    Err("请先发布项目配置再导出".to_string().into())
}
pub(crate) async fn workspace_requests(
    State(a): State<App>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    catalog::Catalog::load(&a.store)?.get("workspaces", &id)?;
    Ok(Json(
        crate::gateway_container::requests(&a.gateway, &id).await?,
    ))
}

#[derive(Deserialize)]
pub(crate) struct Trial {
    prompt: String,
}

pub(crate) async fn preview(
    State(a): State<App>,
    Path(id): Path<String>,
    Json(trial): Json<Trial>,
) -> Result<Json<Value>> {
    if trial.prompt.trim().is_empty() {
        return Err("请输入试跑问题".to_string().into());
    }
    let gate = a
        .gate
        .clone()
        .try_read_owned()
        .map_err(|_| Error(StatusCode::CONFLICT, "部署正在变更".into()))?;
    let cat = catalog::Catalog::load(&a.store)?;
    let w: catalog::Workspace = cat.data("workspaces", &id)?;
    let g: catalog::Gateway = cat.data("gateways", &w.gateway)?;
    let state = a.runtime.status().await?;
    let owner = state["job"]
        .as_str()
        .ok_or("没有可试跑的模型实例".to_string())?;
    if state["state"] != "running"
        || a.store.setting(&format!("composition:{owner}"))?["id"]
            != if w.deployment.is_empty() {
                g.deployment
            } else {
                w.deployment
            }
    {
        return Err("项目关联的实例尚未运行".to_string().into());
    }
    let config = a.store.job_config(owner)?;
    let mut request = w.generation.request(&config.model_name);
    request["messages"][0]["content"] = trial.prompt.into();
    let job = uuid::Uuid::new_v4().to_string();
    let lease = a
        .jobs
        .reserve(&job, vec![format!("preview:{id}")], true)
        .map_err(|e| Error(StatusCode::CONFLICT, e))?;
    a.store.create(&job, "preview", &config)?;
    a.store.set_setting(
        &format!("composition:{job}"),
        &cat.snapshot("workspaces", &id)?,
    )?;
    let response = json!({"job":job,"request":request});
    tokio::spawn(async move {
        let (_gate, lease) = (gate, lease);
        let cancelled = async {
            while !lease.cancel.load(std::sync::atomic::Ordering::SeqCst) {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
        };
        let result = tokio::select! {
            result = crate::native_inference::completion(&config, request) =>
                result.and_then(|data| a.store.set_setting(&format!("preview:{job}"), &data)),
            _ = cancelled => Err("任务已取消".to_owned()),
        };
        let (status, detail) = match result {
            Ok(()) => ("succeeded", "试跑完成".into()),
            Err(e) if e == "任务已取消" => ("cancelled", e),
            Err(e) => ("failed", e),
        };
        let _ = a.store.update(&job, status, &detail);
    });
    Ok(Json(response))
}
pub(crate) async fn preview_result(
    State(a): State<App>,
    Path((id, job)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let snapshot = a.store.setting(&format!("composition:{job}"))?;
    if snapshot["kind"] != "workspaces" || snapshot["id"] != id {
        return Err("试跑任务不属于此项目".to_string().into());
    }
    let (status, detail) = a.store.job_state(&job)?;
    Ok(Json(
        json!({"status":status,"detail":detail,"result":a.store.setting(&format!("preview:{job}"))?}),
    ))
}
