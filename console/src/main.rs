mod admin;
mod artifacts;
mod backup;
mod catalog;
mod catalog_api;
mod certificate_api;
mod command;
mod developer_portal;
mod developer_store;
mod docker;
mod gateway_api;
mod limits;
mod usage_analytics;
mod vllm;
mod workspace_api;
mod workspace_provider;
mod workspace_release;
mod workspace_store;
use catalog_api::{
    catalog_delete, catalog_get, catalog_put, deployment_preview, image_status, resolve_action,
    Scope,
};
mod config;
mod download_progress;
mod download_storage;
mod engine_metrics;
mod environment;
mod executor;
mod gateway;
mod gateway_container;
mod generation;
mod gpu_processes;
mod host_metrics;
mod host_setup;
mod image_sources;
mod job_control;
mod local_images;
mod local_models;
mod model_storage;
mod monitor;
mod native_inference;
mod native_owner;
mod presets;
mod process;
mod pull_terminal;
mod runtime;
mod services;
mod store;
mod tasks;
mod telemetry;
mod verification;
mod web_assets;

use axum::{
    extract::{Path, Query, Request, State},
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use config::Config;
use fs2::FileExt;
use runtime::Runtime;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::Arc,
};
use store::Store;
use tokio::sync::RwLock;

#[derive(Clone)]
struct App {
    store: Arc<Store>,
    runtime: Runtime,
    gateway: gateway::Gateway,
    token: String,
    admin: Option<Arc<admin::Admin>>,
    gate: Arc<RwLock<()>>,
    catalog_gate: Arc<tokio::sync::Mutex<()>>,
    jobs: Arc<job_control::Jobs>,
}
struct Error(StatusCode, String);
impl From<String> for Error {
    fn from(s: String) -> Self {
        Self(StatusCode::BAD_REQUEST, s)
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
type Result<T> = std::result::Result<T, Error>;
async fn auth(State(a): State<App>, request: Request, next: Next) -> Response {
    let write = !matches!(
        *request.method(),
        axum::http::Method::GET | axum::http::Method::HEAD
    );
    let allowed = if let Some(admin) = &a.admin {
        admin.authorize(request.headers(), write)
    } else {
        request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            == Some(&format!("Bearer {}", a.token))
    };
    if !allowed {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"请登录控制台；写操作需有效会话和 CSRF 校验"})),
        )
            .into_response();
    }
    let source = if std::env::var("PHYXI_TRUST_GATEWAY").as_deref() == Ok("1") {
        request
            .headers()
            .get("x-phyxi-client-ip")
            .and_then(|v| v.to_str().ok())
            .map(String::from)
    } else {
        None
    };
    let action = format!("{} {}", request.method(), request.uri().path());
    let mut response = next.run(request).await;
    if write {
        let _ = a.store.audit_source(
            "admin",
            &action,
            response.status().as_u16(),
            source.as_deref(),
            response
                .headers()
                .get(header::LOCATION)
                .and_then(|h| h.to_str().ok())
                .and_then(|s| s.strip_prefix("/api/jobs/")),
        );
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}
fn router(app: App) -> Router {
    let api = Router::new()
        .route(
            "/native-inference",
            get(|| async { Json(json!({"binaries":native_inference::binaries()})) }),
        )
        .route(
            "/native-inference/{port}/models",
            get(|Path(port): Path<u16>| async move {
                Ok::<_, Error>(Json(
                    json!({"models":native_inference::models(port).await?}),
                ))
            }),
        )
        .route(
            "/models/{id}/download-preview",
            get(catalog_api::download_preview),
        )
        .route(
            "/download-storage",
            get(download_storage::info).put(download_storage::save),
        )
        .route(
            "/image-sources",
            get(|State(a): State<App>| async move {
                image_sources::info(&a.runtime.data)
                    .map(Json)
                    .map_err(Error::from)
            })
            .put(
                |State(a): State<App>, Json(value): Json<image_sources::Sources>| async move {
                    let _permit = a.gate.clone().try_write_owned().map_err(|_| {
                        Error(
                            StatusCode::CONFLICT,
                            "任务执行中，请稍后修改镜像来源".into(),
                        )
                    })?;
                    image_sources::save(&a.runtime.data, &value)?;
                    image_sources::info(&a.runtime.data)
                        .map(Json)
                        .map_err(Error::from)
                },
            ),
        )
        .route(
            "/deployments/{id}/comparison",
            get(catalog_api::deployment_comparison),
        )
        .route(
            "/workspaces/{id}/requests",
            get(workspace_api::workspace_requests),
        )
        .route(
            "/workspaces/{id}/credential",
            get(|| async { StatusCode::GONE }).post(|| async { StatusCode::GONE }),
        )
        .route(
            "/gateways/{id}/certificate",
            get(certificate_api::certificate_status)
                .post(certificate_api::certificate_upload)
                .layer(axum::extract::DefaultBodyLimit::max(220000)),
        )
        .route(
            "/gateways/{id}/readiness",
            get(gateway_api::gateway_readiness),
        )
        .route(
            "/gateways/{id}/csr",
            get(certificate_api::csr_download).post(certificate_api::csr_create),
        )
        .route("/presets", get(|| async { Json(presets::list()) }))
        .route("/models/{id}/status", get(catalog_api::model_status))
        .route("/models/local-paths", get(catalog_api::local_model_paths))
        .route("/catalog", get(catalog_get))
        .route(
            "/catalog/{kind}/{id}",
            axum::routing::put(catalog_put).delete(catalog_delete),
        )
        .route(
            "/deployments/{id}/performance",
            get(engine_metrics::history),
        )
        .route("/deployments/{id}/preview", get(deployment_preview))
        .route("/workspaces/{id}/preview", post(workspace_api::preview))
        .route(
            "/workspaces/{id}/preview/{job}",
            get(workspace_api::preview_result),
        )
        .route(
            "/workspaces/{id}/export",
            get(workspace_api::workspace_export),
        )
        .route("/images/{id}/status", get(image_status))
        .route("/images/local", get(catalog_api::local_images))
        .route("/config", get(config_get).put(config_save))
        .route("/gpus", get(gpus))
        .route("/environment", get(environment_get))
        .route("/gateway", get(gateway_get).put(gateway_save))
        .route(
            "/workspaces/{id}/release",
            get(workspace_release::show).post(workspace_release::apply),
        )
        .route(
            "/workspaces/{id}/members",
            get(workspace_release::members).post(workspace_release::issue),
        )
        .route(
            "/workspaces/{id}/members/{member}",
            axum::routing::delete(workspace_release::disable).put(workspace_release::enable),
        )
        .route(
            "/workspaces/{id}/keys/{key}",
            axum::routing::delete(workspace_release::revoke),
        )
        .route(
            "/workspaces/{id}/invitations",
            post(workspace_release::invite),
        )
        .route(
            "/workspaces/{id}/teams",
            get(workspace_release::teams).post(workspace_release::create_team),
        )
        .route(
            "/workspaces/{id}/teams/{team}/members",
            get(workspace_release::team_members).post(workspace_release::add_team_member),
        )
        .route(
            "/workspaces/{id}/members/{member}/keys",
            get(workspace_release::member_keys),
        )
        .route(
            "/workspaces/{id}/teams/{team}",
            axum::routing::delete(workspace_release::remove_team),
        )
        .route(
            "/workspaces/{id}/teams/{team}/members/{member}",
            axum::routing::delete(workspace_release::remove_member),
        )
        .route("/teams/{team}/projects", get(developer_portal::projects))
        .route("/teams", get(developer_portal::teams))
        .route(
            "/workspaces/{id}/grants/{team}",
            axum::routing::put(developer_portal::grant).delete(developer_portal::grant),
        )
        .route(
            "/workspaces/{id}/members/{member}/activation",
            post(developer_portal::activate_link),
        )
        .route("/members", get(workspace_release::directory))
        .route("/usage", get(workspace_release::usage))
        .route("/reports", get(reports))
        .route("/services", get(service_status))
        .route("/services/gateway/logs", get(gateway_logs))
        .route("/telemetry", get(telemetry_get))
        .route("/monitor", get(monitor_get))
        .route("/monitor/latest", get(monitor_latest))
        .route("/monitor/gpus", get(gpu_monitor_get))
        .route("/metrics", get(metrics))
        .route("/model-metrics", get(model_metrics))
        .route("/status", get(status))
        .route("/logs", get(logs))
        .route("/jobs", get(jobs))
        .route("/jobs/{id}", get(job_detail))
        .route("/jobs/{id}/events", get(events))
        .route("/actions/{action}", post(action));
    let api = if executor::proxy() {
        Router::new().fallback(executor::forward)
    } else {
        api
    };
    let api = api
        .route(
            "/audit",
            get(|State(a): State<App>| async move {
                a.store.audit_rows().map(Json).map_err(Error::from)
            }),
        )
        .layer(middleware::from_fn_with_state(app.clone(), auth));
    Router::new()
        .route("/api/auth/info", get(admin::info))
        .route("/api/auth/login", post(admin::login))
        .route("/api/auth/logout", post(admin::logout))
        .route(
            "/",
            get(|State(a): State<App>, headers: axum::http::HeaderMap| async move {
                if a.admin.as_ref().is_some_and(|admin| !admin.authorize(&headers, false)) {
                    return axum::response::Redirect::to("/login").into_response();
                }
                web_assets::page_asset("/",&headers)
            }),
        )
        .route("/login",get(web_assets::static_asset))
        .route("/login.js",get(web_assets::static_asset))
        .route("/app.js",get(web_assets::static_asset))
        .route("/select.css",get(web_assets::static_asset))
        .route("/style.css",get(web_assets::static_asset))
        .route("/model-path-picker.js",get(web_assets::static_asset))
        .route("/server-monitor.js",get(web_assets::static_asset))
        .route("/server-monitor.css",get(web_assets::static_asset))
        .route("/brands/qwen.webp", get(|| async { ([(header::CONTENT_TYPE, "image/webp")], include_bytes!("../web/brands/qwen.webp").as_slice()) }))
        .route("/brands/glm.webp", get(|| async { ([(header::CONTENT_TYPE, "image/webp")], include_bytes!("../web/brands/glm.webp").as_slice()) }))
        .route("/brands/deepseek.webp", get(|| async { ([(header::CONTENT_TYPE, "image/webp")], include_bytes!("../web/brands/deepseek.webp").as_slice()) }))
        .route("/ui/{*path}", get(web_assets::module))
        .nest("/api", api)
        .layer(axum::extract::DefaultBodyLimit::max(16384))
        .layer(middleware::from_fn(|request:Request,next:Next| async move {
            let mut response=next.run(request).await;
            response.headers_mut().entry(header::CACHE_CONTROL).or_insert_with(|| "no-store".parse().unwrap());
            for (name,value) in [("x-content-type-options","nosniff"),("referrer-policy","no-referrer"),("content-security-policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")] {response.headers_mut().insert(axum::http::HeaderName::from_static(name),value.parse().unwrap());}
            response
        }))
        .with_state(app)
}
async fn model_metrics(State(a): State<App>) -> Result<Json<Value>> {
    let c = tasks::active_config(&a.runtime, &a.store).await?;
    let (status, text) =
        verification::request(&a.runtime.data, &c, None, "/metrics", None, true).await?;
    if status != 200 {
        return Err(Error(
            StatusCode::BAD_REQUEST,
            "当前引擎未提供 metrics，请检查引擎启动选项".into(),
        ));
    }
    Ok(Json(json!({"text":text})))
}
async fn monitor_latest(State(a): State<App>) -> Result<Json<Value>> {
    Ok(Json(a.store.monitor_latest()?))
}
#[derive(Deserialize)]
struct MonitorRange {
    seconds: Option<i64>,
    #[serde(default)]
    after: i64,
}
impl MonitorRange {
    fn history(&self, store: &Store, gpu: bool) -> Result<Json<Value>> {
        let seconds = self.seconds.unwrap_or(if gpu { 3600 } else { 86400 });
        let bucket = match (seconds, gpu) {
            (86400, false) if self.seconds.is_none() => 1,
            (3600, true) => 10,
            (3600, false) => 15,
            (21600, _) => 60,
            (86400, _) => 180,
            _ => return Err("监控时间范围只支持 1、6 或 24 小时".to_string().into()),
        };
        if self.after < 0 {
            return Err("采样时间不能为负数".to_string().into());
        }
        Ok(Json(
            store.monitor_history(gpu, seconds, bucket, self.after)?,
        ))
    }
}
async fn monitor_get(
    State(a): State<App>,
    Query(range): Query<MonitorRange>,
) -> Result<Json<Value>> {
    range.history(&a.store, false)
}
async fn gpu_monitor_get(
    State(a): State<App>,
    Query(range): Query<MonitorRange>,
) -> Result<Json<Value>> {
    range.history(&a.store, true)
}
async fn telemetry_get(State(a): State<App>) -> Result<Json<Value>> {
    Ok(Json(a.store.setting("telemetry")?))
}
async fn metrics(State(a): State<App>) -> Result<String> {
    Ok(telemetry::prometheus(&a.store)?)
}
async fn environment_get(State(a): State<App>) -> Json<Value> {
    Json(environment::inspect(&a.runtime).await)
}
async fn gateway_get(State(a): State<App>) -> Result<Json<Value>> {
    Ok(Json(
        json!({"config":tasks::gateway_config(&a.store)?,"running":a.gateway.running().await?}),
    ))
}
async fn gateway_save(
    State(a): State<App>,
    Json(c): Json<gateway::GatewayConfig>,
) -> Result<Json<Value>> {
    c.validate()?;
    a.store.set_setting(
        "gateway_config",
        &serde_json::to_value(c).map_err(|e| e.to_string())?,
    )?;
    Ok(Json(json!({"saved":true})))
}
async fn gateway_logs(State(a): State<App>) -> Result<Json<Value>> {
    if gateway_container::name().is_some() || services::enabled() {
        let text = gateway_container::logs(&a.gateway).await?;
        return Ok(Json(json!({"text":text})));
    }
    let text = match process::log_tail(&a.gateway.dir.join("error.log")) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string().into()),
    };
    Ok(Json(json!({"text":text,"source":"native_gateway"})))
}
async fn service_status(State(a): State<App>) -> Result<Json<Value>> {
    Ok(Json(services::status(&a.runtime).await?))
}
async fn reports(State(a): State<App>) -> Result<Json<Value>> {
    Ok(Json(
        json!({"verification":a.store.setting("last_verification")?,"releases":a.store.setting("releases")?}),
    ))
}
async fn config_get(State(a): State<App>) -> Result<Json<Config>> {
    Ok(Json(a.store.config()?))
}
async fn config_save(State(a): State<App>, Json(mut c): Json<Config>) -> Result<Json<Value>> {
    if let Some(source) = &c.source {
        source.validate()?;
        c.model_path = download_storage::target(&download_storage::selected(&a)?, source)
            .display()
            .to_string();
    }
    c.validate()?;
    a.store.save(&c)?;
    Ok(Json(json!({"saved":true})))
}
async fn gpus(State(a): State<App>) -> Result<Json<Vec<runtime::Gpu>>> {
    Ok(Json(a.runtime.gpus().await?))
}
async fn status(State(a): State<App>) -> Result<Json<Value>> {
    let mut status = a.runtime.status().await?;
    if let Some(job) = status["job"].as_str() {
        status["composition"] = a.store.setting(&format!("composition:{job}"))?;
    }
    Ok(Json(status))
}
async fn logs(State(a): State<App>) -> Result<Json<Value>> {
    Ok(Json(json!({"text":a.runtime.logs().await?})))
}
async fn jobs(State(a): State<App>) -> Result<Json<Value>> {
    let mut rows = Vec::new();
    for job in a.store.jobs()? {
        rows.push(job_view(&a.store, &job)?);
    }
    Ok(Json(json!(rows)))
}
fn job_view(store: &store::Store, job: &store::Job) -> Result<Value> {
    let mut row = serde_json::to_value(job).map_err(|e| e.to_string())?;
    row["composition"] = store.setting(&format!("composition:{}", job.id))?;
    let mut progress = store.setting(&format!("progress:{}", job.id))?;
    if let Some(object) = progress.as_object_mut() {
        object.remove("pending");
        object.remove("escape_state");
        object.remove("expected_bytes");
    }
    row["progress"] = progress;
    Ok(row)
}
async fn job_detail(State(a): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    let job = a
        .store
        .jobs_matching(Some(&id))?
        .pop()
        .ok_or_else(|| Error(StatusCode::NOT_FOUND, "找不到这条任务".into()))?;
    Ok(Json(job_view(&a.store, &job)?))
}
#[derive(Deserialize)]
struct Cursor {
    #[serde(default)]
    after: i64,
    #[serde(default)]
    tail: bool,
}
async fn events(
    State(a): State<App>,
    Path(id): Path<String>,
    Query(cursor): Query<Cursor>,
) -> Result<Json<Vec<store::Event>>> {
    Ok(Json(if cursor.tail {
        a.store.recent_events(&id)?
    } else {
        a.store.events(&id, cursor.after)?
    }))
}
async fn action(
    State(a): State<App>,
    Path(action): Path<String>,
    Query(scope): Query<Scope>,
) -> Result<Response> {
    if action == "cancel" {
        let id = a
            .jobs
            .cancel(scope.job_id.as_deref())
            .map_err(|e| Error(StatusCode::CONFLICT, e))?;
        return Ok(accepted_job(&id, json!({"cancelling":true,"id":id})));
    }

    if !tasks::ACTIONS.contains(&action.as_str()) {
        return Err(Error(StatusCode::NOT_FOUND, "未知操作".into()));
    }
    // Transfers share the configuration read lock; lifecycle/host mutations require exclusivity.
    let parallel = ["download", "pull_image", "services_start"].contains(&action.as_str());
    let conflict = || Error(StatusCode::CONFLICT, "存在冲突任务，请等待完成".into());
    let read = if parallel {
        Some(a.gate.clone().try_read_owned().map_err(|_| conflict())?)
    } else {
        None
    };
    let write = if parallel {
        None
    } else {
        Some(a.gate.clone().try_write_owned().map_err(|_| conflict())?)
    };
    let (c, gateway_config, context) = resolve_action(&a, &action, &scope).await?;
    if action == "start" {
        c.validate()?;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let sources = image_sources::load(&a.runtime.data)?;
    let resources = match action.as_str() {
        "pull_image" => vec![format!("image:{}", sources.resolve(&c.image)?)],
        "download" => {
            let path = if let Some(mut source) = c.source.clone() {
                let directory =
                    download_storage::root_for(std::path::Path::new(&c.model_path), &source)?;
                source.file.clear();
                download_storage::target(&directory, &source)
                    .display()
                    .to_string()
            } else {
                c.model_path.clone()
            };
            vec![format!("weights:{path}")]
        }
        "services_start" => vec![
            "gateway".into(),
            format!("image:{}", sources.resolve(&sources.gateway_image)?),
        ],
        _ => vec!["control".into()],
    };
    let lease = a
        .jobs
        .reserve(
            &id,
            resources,
            !["prepare", "repair_toolkit"].contains(&action.as_str()),
        )
        .map_err(|e| Error(StatusCode::CONFLICT, e))?;
    a.store
        .set_setting(&format!("composition:{id}"), &context)?;
    a.store.create(&id, &action, &c)?;
    let response = accepted_job(&id, json!({"id":id}));
    tokio::spawn(async move {
        let (_read, _write) = (read, write);
        let _lease = lease;
        let result = tasks::run(
            &a.runtime,
            &a.gateway,
            &action,
            (&c, &gateway_config),
            &id,
            a.store.clone(),
            _lease.cancel.clone(),
        )
        .await;
        let (status, detail) = match result {
            Ok(detail) => {
                if action == "gateway_start" || action == "gateway_apply" {
                    let _ = a.store.set_setting("active_gateway", &context);
                }
                if action == "gateway_stop" {
                    let _ = a.store.set_setting("active_gateway", &Value::Null);
                }
                ("succeeded", detail)
            }
            Err(e) => {
                let state = if e == "任务已取消" {
                    "cancelled"
                } else {
                    "failed"
                };
                (state, e)
            }
        };
        if let Err(e) = a
            .store
            .event(&id, &detail)
            .and_then(|_| a.store.update(&id, status, &detail))
        {
            eprintln!("Task {id} persistence failed: {e}");
        }
    });
    Ok(response)
}
fn accepted_job(id: &str, body: Value) -> Response {
    (
        StatusCode::ACCEPTED,
        [(header::LOCATION, format!("/api/jobs/{id}"))],
        Json(body),
    )
        .into_response()
}
pub(crate) fn private_file(path: &std::path::Path) -> std::io::Result<String> {
    match fs::read_to_string(path) {
        Ok(v) => {
            let v = v.trim().to_string();
            if v.len() < 32 {
                return Err(std::io::Error::other("invalid identity/token file"));
            }
            Ok(v)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let v = uuid::Uuid::new_v4().to_string();
            let mut o = OpenOptions::new();
            o.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                o.mode(0o600);
            }
            let mut f = o.open(path)?;
            f.write_all(v.as_bytes())?;
            f.sync_all()?;
            Ok(v)
        }
        Err(e) => Err(e),
    }
}
#[tokio::main(worker_threads = 2)]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("--prepare-host") {
        return environment::prepare_host().await.map_err(Into::into);
    }
    if std::env::args().nth(1).as_deref() == Some("--prepare-toolkit") {
        return host_setup::prepare(&std::env::args().nth(2).unwrap_or_default())
            .await
            .map_err(Into::into);
    }
    if !matches!(
        std::env::args().nth(1).as_deref(),
        None | Some("--restore" | "--set-admin" | "--backup")
    ) {
        return Err("未知启动参数".into());
    }
    let data = PathBuf::from(std::env::var("PHYXI_STATE_DIR").unwrap_or(".phyxi-console".into()));
    if std::env::args().nth(1).as_deref() == Some("--restore") {
        use std::io::Read;
        let input = std::env::args().nth(2).ok_or("需要备份文件路径")?;
        if !data.is_absolute() {
            return Err("恢复需要绝对状态目录路径".into());
        }
        let data = fs::canonicalize(data.parent().ok_or("恢复路径无父目录")?)?
            .join(data.file_name().ok_or("恢复路径必须包含目录名")?);
        let mut password = zeroize::Zeroizing::new(String::new());
        std::io::stdin().take(1024).read_to_string(&mut password)?;
        backup::restore(
            std::path::Path::new(&input),
            &data,
            password.trim_end_matches(['\r', '\n']),
        )?;
        println!("恢复完成；会话未恢复，请检查资源和路径后再启动。");
        return Ok(());
    }

    fs::create_dir_all(&data)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700))?;
    }
    let data = fs::canonicalize(data)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("server.lock"))?;
    lock.try_lock_exclusive()
        .map_err(|_| "此状态目录已有控制台运行")?;
    if std::env::args().nth(1).as_deref() == Some("--set-admin") {
        use std::io::Read;
        let mut password = String::new();
        std::io::stdin().take(1024).read_to_string(&mut password)?;
        admin::set_password(&data, password.trim_end_matches(['\r', '\n']))?;
        println!("管理员密码已设置；重启控制台后旧会话失效。");
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("--backup") {
        use std::io::Read;
        let output = std::env::args().nth(2).ok_or("需要备份输出路径")?;
        let mut password = zeroize::Zeroizing::new(String::new());
        std::io::stdin().take(1024).read_to_string(&mut password)?;
        backup::create(
            &data,
            std::path::Path::new(&output),
            password.trim_end_matches(['\r', '\n']),
        )?;
        println!("加密备份完成（不含权重与登录会话）。");
        return Ok(());
    }
    let host = crate::docker::host();
    if !host.starts_with("unix:///") {
        return Err("首版仅支持本地 Unix Docker socket".into());
    }
    let port: u16 = std::env::var("PHYXI_PORT")
        .unwrap_or("8765".into())
        .parse()?;
    if std::env::var("PHYXI_REQUIRE_ADMIN").as_deref() == Ok("1")
        && !data.join("admin.hash").is_file()
    {
        return Err("请先初始化管理员账户".into());
    }
    let app = App {
        store: Arc::new(Store::open(&data.join("state.db"))?),
        gateway: gateway::Gateway::new(&data),
        runtime: Runtime::new(private_file(&data.join("owner"))?, host, data.clone()),
        token: private_file(&data.join("token"))?,
        admin: if executor::enabled() {
            None
        } else {
            admin::Admin::load(&data)?
        },
        gate: Arc::new(RwLock::new(())),
        catalog_gate: Arc::new(tokio::sync::Mutex::new(())),
        jobs: Arc::new(job_control::Jobs::default()),
    };
    if !executor::proxy() {
        catalog::migrate(&app.store)?;
        workspace_release::migrate(&app.store)?;
        workspace_provider::start(app.clone()).await?;
        engine_metrics::start(app.clone());
        telemetry::start(app.store.clone(), app.runtime.clone());
        monitor::start(app.store.clone(), data.clone());
    }
    if executor::enabled() {
        return executor::serve(app).await;
    }
    let bind: std::net::Ipv4Addr = std::env::var("PHYXI_BIND")
        .unwrap_or("127.0.0.1".into())
        .parse()?;
    if !bind.is_loopback()
        && (app.admin.is_none() || std::env::var("PHYXI_LOCAL_HTTP_LOGIN").as_deref() == Ok("1"))
    {
        return Err("非回环控制台必须启用管理员密码及 Secure 会话，并通过 HTTPS 网关接入".into());
    }
    let listener = tokio::net::TcpListener::bind((bind, port)).await?;
    println!(
        "PhyXi console: http://127.0.0.1:{}\n访问令牌文件: {}",
        listener.local_addr()?.port(),
        data.join("token").display()
    );
    axum::serve(listener, router(app))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    drop(lock);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use tower::ServiceExt;
    fn app() -> App {
        App {
            store: Arc::new(Store::open(std::path::Path::new(":memory:")).unwrap()),
            gateway: gateway::Gateway::new(&std::env::temp_dir()),
            runtime: Runtime::new(
                "test".into(),
                "unix:///var/run/docker.sock".into(),
                std::env::temp_dir(),
            ),
            token: "test-token".into(),
            admin: None,
            gate: Arc::new(RwLock::new(())),
            catalog_gate: Arc::new(tokio::sync::Mutex::new(())),
            jobs: Arc::new(job_control::Jobs::default()),
        }
    }
    #[tokio::test]
    async fn requires_auth_and_rejects_invalid_configuration() {
        let r = router(app());
        let q = Request::builder()
            .uri("/api/config")
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(
            r.clone().oneshot(q).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        let q = Request::builder()
            .uri("/api/config")
            .header("authorization", "Bearer test-token")
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(r.clone().oneshot(q).await.unwrap().status(), StatusCode::OK);
        let q = Request::builder()
            .method("PUT")
            .uri("/api/config")
            .header("authorization", "Bearer test-token")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                serde_json::to_string(&Config::default()).unwrap(),
            ))
            .unwrap();
        assert_eq!(
            r.oneshot(q).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
    }
    #[tokio::test]
    async fn serializes_actions() {
        let a = app();
        let permit = a.gate.clone().write_owned().await;
        let q = Request::builder()
            .method("POST")
            .uri("/api/actions/stop")
            .header("authorization", "Bearer test-token")
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(
            router(a).oneshot(q).await.unwrap().status(),
            StatusCode::CONFLICT
        );
        drop(permit);
    }
}
