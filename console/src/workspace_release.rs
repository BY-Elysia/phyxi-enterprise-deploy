//! One published contract supplies the model identity, documentation and client exports.
use crate::{
    catalog::{Catalog, Deployment, Gateway, Model, Parameters, Workspace, DEFAULT_API_KEY_ENV},
    workspace_store::{Filters, Issue},
    App, Error, Result,
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        eprintln!("workspace storage: {e}");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "接入数据存储不可用".into(),
        )
    }
}
pub fn fingerprint(v: &Value) -> String {
    format!("{:x}", Sha256::digest(v.to_string()))
}
pub fn draft(cat: &Catalog, id: &str) -> std::result::Result<Value, String> {
    let w: Workspace = cat.data("workspaces", id)?;
    let g: Gateway = cat.data("gateways", &w.gateway)?;
    let target = if w.deployment.is_empty() {
        &g.deployment
    } else {
        &w.deployment
    };
    let d: Deployment = cat.data("deployments", target)?;
    let external = d.mode == crate::native_inference::Mode::External;
    let model = if !d.model_name.is_empty() {
        d.model_name.clone()
    } else {
        cat.data::<Model>("models", &d.model)?.model_name
    };
    if model.is_empty() {
        return Err("实例尚未配置 API 模型名".into());
    }
    let params = if external {
        None
    } else {
        Some(cat.data::<Parameters>("runtimes", &d.runtime)?)
    };
    let snap = cat.snapshot("deployments", target)?;
    let base = format!("https://{}:{}/workspace", g.config.domain, g.config.port);
    Ok(json!({
        "workspace": id,
        "name": cat.get("workspaces", id)?.name,
        "gateway": w.gateway,
        "deployment": target,
        "deployment_name": snap["name"],
        "fingerprint": fingerprint(&snap),
        "model": model,
        "context": params.as_ref().map(|r|r.max_model_len),
        "tools_configured": params.as_ref().map(|r|r.verify_tools || !r.tool_parser.is_empty()),
        "images_configured": params.as_ref().map(|r|r.verify_images),
        "code_configured": params.as_ref().map(|r|r.verify_code),
        "generation": w.generation,
        "env": w.credential_env,
        "base_url": format!("{base}/v1"),
        "docs_url": format!("{base}/docs"),
        "external": external,
        "port": d.port
    }))
}

/// Older records inherited their deployment from the gateway. Pin it once on upgrade.
pub fn migrate(store: &crate::Store) -> std::result::Result<(), String> {
    let mut cat = Catalog::load(store)?;
    let records = cat.records.get("workspaces").cloned().unwrap_or_default();
    for (id, record) in records {
        if record.data.get("deployment").is_some() {
            continue;
        }
        let Ok(contract) = draft(&cat, &id) else {
            continue;
        };
        let mut record = record;
        record.data["deployment"] = contract["deployment"].clone();
        cat.put("workspaces", &id, record)?;
        store
            .save_catalog_with_release(&cat, &id, &contract)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn client(contract: &Value) -> Value {
    let model = contract["model"].as_str().unwrap_or_default();
    let env = contract["env"].as_str().unwrap_or(DEFAULT_API_KEY_ENV);
    let mut request = contract["generation"].clone();
    request["model"] = json!(model);
    request["messages"] = json!([{"role":"user","content":"Hello"}]);
    let inputs = if contract["images_configured"] == true {
        json!(["text", "image"])
    } else {
        json!(["text"])
    };
    let mut entry = json!({
        "name": model,
        "body": contract["generation"],
        "capabilities": {"tools": contract["tools_configured"] == true, "input": inputs, "output": ["text"]}
    });
    if let Some(context) = contract["context"].as_u64() {
        let output = contract["generation"]["max_tokens"]
            .as_u64()
            .unwrap_or(context)
            .min(context);
        entry["limit"] = json!({"context": context, "output": output});
    }
    let base = &contract["base_url"];
    json!({
        "base_url": base, "model": model, "credential_env": env,
        "generation": contract["generation"], "request_template": request,
        "opencode_v2": {
            "$schema": "https://opencode.ai/config.json",
            "model": format!("phyxi/{model}"),
            "providers": {"phyxi": {
                "name": "Workspace API", "package": "@opencode/ai/providers/openai-compatible",
                "settings": {"baseURL": base, "apiKey": format!("{{env:{env}}}")},
                "models": {(model): entry}
            }}
        }
    })
}
pub async fn document(a: &App, c: &Value, revision: i64) -> Value {
    let state = crate::workspace_provider::target(a, c).await;
    let verified = a
        .store
        .setting(&format!(
            "verified-deployment:{}",
            c["fingerprint"].as_str().unwrap_or("")
        ))
        .unwrap_or_default();
    let capability = |configured: &Value, name: &str| {
        if verified["passed"] == true
            && verified["cases"]
                .as_array()
                .is_some_and(|cs| cs.iter().any(|x| x["name"] == name && x["passed"] == true))
        {
            "verified"
        } else if configured == true {
            "configured"
        } else {
            "unknown"
        }
    };
    let client = client(c);
    let env = c["env"].as_str().unwrap_or(DEFAULT_API_KEY_ENV);
    let base = c["base_url"].as_str().unwrap_or_default();
    let request = &client["request_template"];
    let payload = request.to_string();
    // POSIX single-quote escaping also covers user-defined stop sequences.
    let quoted = payload.replace(char::from(39), "'\"'\"'");
    let curl = [
        format!("curl '{base}/chat/completions'"),
        format!(r#"-H "Authorization: Bearer ${env}""#),
        "-H 'Content-Type: application/json'".into(),
        format!("--data-binary '{quoted}'"),
    ]
    .join(" \\\n  ");
    let python=format!("import os, json, urllib.request\nreq = urllib.request.Request({:?}, data={}.encode('utf-8'), headers={{'Authorization':'Bearer '+os.environ[{env:?}], 'Content-Type':'application/json'}})\nprint(json.load(urllib.request.urlopen(req)))",format!("{base}/chat/completions"),json!(payload));
    let status = state.map(|_| "ready").unwrap_or_else(|e| e);
    let status_label = match status {
        "ready" => "就绪",
        "instance_starting" => "启动中",
        "instance_changed" => "运行配置已变更",
        "instance_offline" => "离线",
        "instance_unconfigured" => "未配置",
        _ => "状态未知",
    };
    let mut stream = request.clone();
    stream["stream"] = json!(true);
    stream["stream_options"] = json!({"include_usage":true});
    json!({
        "workspace": c["name"], "revision": revision, "instance": c["deployment_name"],
        "status": status, "status_label": status_label, "context": c["context"],
        "capabilities": {
            "text": capability(&json!(true), "真实文本生成"),
            "tools": capability(&c["tools_configured"], "两轮工具调用"),
            "images": capability(&c["images_configured"], "图片理解"),
            "code": capability(&c["code_configured"], "代码修复（列表末项）")
        },
        "docs_url": c["docs_url"], "client": client,
        "examples": {"request.json":request, "curl":curl, "python":python, "stream":stream},
        "errors": {
            "401":"密钥无效、过期或已撤销", "404":"模型不属于此项目",
            "502":"上游模型服务连接失败", "503":"实例离线、正在变更或运行版本与已发布版本不一致"
        }
    })
}
pub fn openapi(doc: &Value) -> Value {
    static TEMPLATE: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../workspace-openapi.json"))
            .expect("embedded OpenAPI schema")
    });
    let mut spec = TEMPLATE.clone();
    spec["info"]["title"] = doc["workspace"].clone();
    spec["info"]["version"] = json!(doc["revision"].to_string());
    spec["servers"] = json!([{"url":doc["client"]["base_url"]}]);
    let props = &mut spec["components"]["schemas"]["ChatRequest"]["properties"];
    props["model"]["const"] = doc["client"]["model"].clone();
    if doc["capabilities"]["tools"] != "unknown" {
        props["tools"] = json!({"type":"array","items":{"type":"object"}});
        props["tool_choice"] = json!({"oneOf":[{"type":"string"},{"type":"object"}]});
    }
    spec["paths"]["/chat/completions"]["post"]["requestBody"]["content"]["application/json"]
        ["example"] = doc["client"]["request_template"].clone();
    spec
}
pub async fn show(State(a): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    let cat = Catalog::load(&a.store)?;
    let current = a.store.release(&id)?;
    let pending = draft(&cat, &id);
    if let Some((rev, c)) = current {
        let doc = document(&a, &c, rev).await;
        return Ok(Json(
            json!({"revision":rev,"published":doc,"openapi":openapi(&doc),"draft":pending.as_ref().ok(),"draft_token":pending.as_ref().ok().map(fingerprint),"draft_error":pending.as_ref().err(),"changed":pending.as_ref()!=Ok(&c)}),
        ));
    }
    let draft = pending?;
    Ok(Json(
        json!({"revision":0,"changed":true,"draft_token":fingerprint(&draft),"draft":draft}),
    ))
}
#[derive(Deserialize)]
pub struct Apply {
    revision: i64,
    fingerprint: String,
}
pub async fn apply(
    State(a): State<App>,
    Path(id): Path<String>,
    Json(body): Json<Apply>,
) -> Result<Json<Value>> {
    let _lock = a.catalog_gate.lock().await;
    let cat = Catalog::load(&a.store)?;
    let c = draft(&cat, &id)?;
    if fingerprint(&c) != body.fingerprint {
        return Err(Error(StatusCode::CONFLICT, "配置已变更，请刷新".into()));
    }
    let rev = a
        .store
        .publish_workspace(&id, &c, body.revision)
        .map_err(|e| Error(StatusCode::CONFLICT, e))?;
    Ok(Json(json!({"revision":rev})))
}
#[derive(Deserialize)]
pub struct Named {
    name: String,
}
pub async fn teams(State(a): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    Ok(Json(json!(a.store.teams(&id)?)))
}
pub async fn team_members(
    State(a): State<App>,
    Path((id, team)): Path<(String, String)>,
) -> Result<Json<Value>> {
    Ok(Json(json!(a.store.team_members(&id, &team)?)))
}
pub async fn create_team(
    State(a): State<App>,
    Path(id): Path<String>,
    Json(body): Json<Named>,
) -> Result<Json<Value>> {
    Ok(Json(a.store.create_team(&id, &body.name)?))
}
pub async fn add_team_member(
    State(a): State<App>,
    Path((id, team)): Path<(String, String)>,
    Json(body): Json<Named>,
) -> Result<Json<Value>> {
    Ok(Json(a.store.add_team_member(&id, &team, &body.name)?))
}
pub async fn remove_member(
    State(a): State<App>,
    Path((id, team, member)): Path<(String, String, String)>,
) -> Result<Json<Value>> {
    if !a.store.remove_team_member(&id, &team, &member)? {
        return Err(Error(StatusCode::NOT_FOUND, "团队中没有这名成员".into()));
    }
    Ok(Json(json!({"removed":true})))
}
pub async fn remove_team(
    State(a): State<App>,
    Path((id, team)): Path<(String, String)>,
) -> Result<Json<Value>> {
    if !a.store.remove_empty_team(&id, &team)? {
        return Err(Error(StatusCode::CONFLICT, "只能删除已清空的团队".into()));
    }
    Ok(Json(json!({"removed":true})))
}
pub async fn members(State(a): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    Ok(Json(json!(a.store.member_keys(&id, None)?)))
}
pub async fn member_keys(
    State(a): State<App>,
    Path((id, member)): Path<(String, String)>,
) -> Result<Json<Value>> {
    Ok(Json(json!(a.store.member_keys(&id, Some(&member))?)))
}
pub async fn issue(
    State(a): State<App>,
    Path(id): Path<String>,
    Json(body): Json<Issue>,
) -> Result<Json<Value>> {
    Ok(Json(a.store.issue(&id, body)?))
}
pub async fn invite(
    State(a): State<App>,
    Path(id): Path<String>,
    Json(body): Json<Issue>,
) -> Result<Json<Value>> {
    let (_, c) = a.store.release(&id)?.ok_or("请先发布项目配置".to_owned())?;
    let v = a.store.invite(&id, body)?;
    Ok(Json(
        json!({"url":format!("{}#invite={}",c["docs_url"].as_str().unwrap_or_default(),v["invitation"].as_str().unwrap_or_default()),"id":v["id"],"member":v["member"]}),
    ))
}
pub async fn revoke(
    State(a): State<App>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Json<Value>> {
    Ok(Json(json!({"revoked":a.store.revoke_personal(&id,&key)?})))
}
pub async fn disable(
    State(a): State<App>,
    Path((id, member)): Path<(String, String)>,
) -> Result<Json<Value>> {
    Ok(Json(
        json!({"revoked":a.store.set_member_enabled(&id,&member,false)?}),
    ))
}
pub async fn enable(
    State(a): State<App>,
    Path((id, member)): Path<(String, String)>,
) -> Result<Json<Value>> {
    Ok(Json(
        json!({"enabled":a.store.set_member_enabled(&id,&member,true)?}),
    ))
}
pub async fn directory(State(a): State<App>) -> Result<Json<Value>> {
    Ok(Json(json!(a.store.member_directory()?)))
}
pub async fn usage(State(a): State<App>, Query(filter): Query<Filters>) -> Result<Json<Value>> {
    if filter
        .since
        .zip(filter.until)
        .is_some_and(|(start, end)| start > end)
    {
        return Err("开始时间须早于结束时间".to_string().into());
    }
    Ok(Json(a.store.usage(&filter)?))
}
