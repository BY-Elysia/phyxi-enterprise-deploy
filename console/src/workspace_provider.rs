//! Restricted data plane for the workspace TLS listener. It exposes no control-plane routes.
use crate::{
    gateway::GatewayConfig, store::Store, workspace_release, workspace_store::UsageEvent, App,
};
use axum::{
    body::{Body, Bytes},
    extract::{Request, State},
    http::{header, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Json, Router,
};
use futures_util::{stream, StreamExt};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc, time::Instant};
use tokio::sync::OwnedRwLockReadGuard;

#[derive(Clone)]
struct Provider {
    app: App,
    secret: String,
}
pub async fn start(app: App) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let data = &app.runtime.data;
    let saved = data.join("workspace-port");
    let default_port = if saved.exists() {
        std::fs::read_to_string(&saved)?.trim().parse::<u16>()?
    } else {
        0
    };
    let bind = std::env::var("PHYXI_WORKSPACE_BIND")
        .unwrap_or_else(|_| format!("127.0.0.1:{default_port}"));
    let listener = tokio::net::TcpListener::bind(bind).await?;
    std::fs::write(saved, listener.local_addr()?.port().to_string())?;
    let state = Provider {
        secret: crate::private_file(&data.join("workspace-ingress.token"))?,
        app,
    };
    let router = Router::new()
        .route("/workspace/portal/{action}", get(dispatch).post(dispatch))
        .route("/workspace/portal.css", get(dispatch))
        .route("/workspace/performance.js", get(dispatch))
        .route("/workspace/portal.js", get(dispatch))
        .route("/workspace/docs", get(dispatch))
        .route("/workspace/api-guide.js", get(dispatch))
        .route("/workspace/keys", axum::routing::post(dispatch))
        .route("/workspace/openapi.json", get(dispatch))
        .route("/workspace/v1/models", get(dispatch))
        .route(
            "/workspace/v1/chat/completions",
            axum::routing::post(dispatch),
        )
        .with_state(state);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, router).await {
            eprintln!("workspace listener: {e}")
        }
    });
    Ok(())
}
pub fn nginx(dir: &Path, c: &GatewayConfig, per_ip: &str) -> Result<String, String> {
    let parent = dir.parent().ok_or("缺少网关状态目录")?;
    let port = std::fs::read_to_string(parent.join("workspace-port"))
        .map_err(|e| e.to_string())?
        .trim()
        .parse::<u16>()
        .map_err(|e| e.to_string())?;
    let host = if std::env::var("PHYXI_GATEWAY_BRIDGE").as_deref() == Ok("1") {
        "console"
    } else {
        "127.0.0.1"
    };
    let token = std::fs::read_to_string(parent.join("workspace-ingress.token"))
        .map_err(|e| e.to_string())?;
    let token = token.trim();
    if !token.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("模型 API 入口凭据格式无效".into());
    }
    let timeout = c.read_timeout_seconds;
    let scope = &c.workspace_scope;
    Ok(format!("  location ^~ /workspace/ {{\n   {per_ip}\n   proxy_pass http://{host}:{port};\n   proxy_http_version 1.1;\n   proxy_set_header Connection \"\";\n   proxy_set_header X-Phyxi-Ingress {token};\n   proxy_set_header X-Phyxi-Gateway {scope};\n   proxy_buffering off;\n   proxy_read_timeout {timeout}s;\n   proxy_send_timeout {timeout}s;\n   send_timeout {timeout}s;\n  }}"))
}

pub async fn target(a: &App, c: &Value) -> Result<(&'static str, u16), &'static str> {
    let state = a.runtime.status().await.map_err(|_| "instance_unknown")?;
    let port = c["port"].as_u64().ok_or("instance_unconfigured")? as u16;
    if c["external"] == true {
        // An unmanaged endpoint can be identified only by its configured address and advertised model.
        let cat = crate::catalog::Catalog::load(&a.store).map_err(|_| "instance_unknown")?;
        let snap = cat
            .snapshot(
                "deployments",
                c["deployment"].as_str().ok_or("instance_unconfigured")?,
            )
            .map_err(|_| "instance_changed")?;
        if c["fingerprint"] != workspace_release::fingerprint(&snap) {
            return Err("instance_changed");
        }
        if let Some(owner) = state["job"].as_str() {
            if a.store.job_config(owner).is_ok_and(|m| m.port == port) {
                return Err("instance_changed");
            }
        }
        crate::native_inference::probe(port, c["model"].as_str().ok_or("instance_unconfigured")?)
            .await
            .map_err(|_| "instance_offline")?;
        return Ok(("127.0.0.1", port));
    }
    let job = state["job"].as_str().ok_or("instance_offline")?;
    let snapshot = a
        .store
        .setting(&format!("composition:{job}"))
        .map_err(|_| "instance_unknown")?;
    if snapshot["id"] != c["deployment"] {
        return Err("instance_offline");
    }
    if workspace_release::fingerprint(&snapshot) != c["fingerprint"] {
        return Err("instance_changed");
    }
    if state["state"] != "running" {
        return Err(if state["state"] == "starting" {
            "instance_starting"
        } else {
            "instance_offline"
        });
    }
    match a
        .store
        .job_state(job)
        .map_err(|_| "instance_unknown")?
        .0
        .as_str()
    {
        "succeeded" => (),
        "running" => return Err("instance_starting"),
        _ => return Err("instance_offline"),
    }
    Ok(a.store
        .job_config(job)
        .map_err(|_| "instance_unknown")?
        .model_endpoint())
}
fn error(status: StatusCode, code: &str) -> Response {
    (
        status,
        Json(json!({"error":{"type":"workspace_api_error","code":code,"message":code}})),
    )
        .into_response()
}
struct Trace {
    db: Arc<Store>,
    event: UsageEvent,
    began: Instant,
}
impl Drop for Trace {
    fn drop(&mut self) {
        self.event.duration_ms = self.began.elapsed().as_millis() as u64;
        if let Err(e) = self.db.usage_event(&self.event) {
            eprintln!("workspace usage: {e}")
        }
    }
}
impl Trace {
    fn reject(mut self, status: StatusCode, code: &str) -> Response {
        self.event.status = status.as_u16();
        self.event.reason = Some(code.into());
        let mut r = error(status, code);
        r.headers_mut()
            .insert("x-request-id", self.event.id.parse().unwrap());
        r
    }
    fn tokens(&mut self, v: &Value) {
        if let Some(choices) = v["choices"].as_array() {
            for reason in choices.iter().filter_map(|c| c["finish_reason"].as_str()) {
                let category = match reason {
                    "stop" | "length" | "tool_calls" | "function_call" | "content_filter"
                    | "error" | "abort" => reason,
                    _ => "other",
                };
                self.event.finishes.insert(category.into());
            }
        }
        if let Some(n) = v["usage"]["prompt_tokens"].as_u64() {
            self.event.input = Some(n)
        }
        if let Some(n) = v["usage"]["prompt_tokens_details"]["cached_tokens"].as_u64() {
            self.event.cached = Some(n);
        }
        if let Some(n) = v["usage"]["completion_tokens"].as_u64() {
            self.event.output = Some(n)
        }
    }
}
async fn dispatch(State(p): State<Provider>, r: Request) -> Response {
    let h = r.headers();
    if h.get("x-phyxi-ingress").and_then(|v| v.to_str().ok()) != Some(p.secret.as_str()) {
        return error(StatusCode::FORBIDDEN, "invalid_ingress");
    }
    let path = r.uri().path().to_owned();
    if path.starts_with("/workspace/portal/") {
        let mut response = crate::developer_portal::handle(&p.app, r)
            .await
            .into_response();
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
        return response;
    }
    if path == "/workspace/portal.css" {
        return (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            concat!(
                include_str!("../web/developer-portal.css"),
                "\n",
                include_str!("../web/select.css")
            ),
        )
            .into_response();
    }
    if path == "/workspace/performance.js" {
        return (
            [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
            include_str!("../web/ui/features/performance.js"),
        )
            .into_response();
    }
    if path == "/workspace/portal.js" {
        return (
            [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
            include_str!("../web/developer-portal.js"),
        )
            .into_response();
    }
    if path == "/workspace/api-guide.js" {
        return (
            [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
            include_str!("../web/ui/features/api-guide.js"),
        )
            .into_response();
    }
    if path == "/workspace/docs" && !h.contains_key(header::AUTHORIZATION) {
        if r.uri().query() == Some("legacy=1") {
            return Html(include_str!("../web/workspace-docs.html")).into_response();
        }
        return Html(include_str!("../web/developer-portal.html")).into_response();
    }
    let scope = h
        .get("x-phyxi-gateway")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let key = h
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    if path == "/workspace/keys" {
        let invitation = key.to_owned();
        let gateway = scope.to_owned();
        #[derive(serde::Deserialize)]
        struct Claim {
            digest: String,
            #[serde(default)]
            label: String,
        }
        let body = match axum::body::to_bytes(r.into_body(), 1024).await {
            Ok(b) => b,
            Err(_) => return error(StatusCode::BAD_REQUEST, "invalid_digest"),
        };
        let Ok(claim) = serde_json::from_slice::<Claim>(&body) else {
            return error(StatusCode::BAD_REQUEST, "invalid_digest");
        };
        let label = claim.label.trim();
        if label.len() > 160 || label.chars().any(char::is_control) {
            return error(StatusCode::BAD_REQUEST, "invalid_label");
        }
        return match p
            .app
            .store
            .claim(&invitation, &gateway, &claim.digest, label)
        {
            Ok(true) => StatusCode::CREATED.into_response(),
            Ok(false) => error(StatusCode::UNAUTHORIZED, "invalid_invitation"),
            Err(_) => error(
                StatusCode::SERVICE_UNAVAILABLE,
                "credential_store_unavailable",
            ),
        };
    }
    let mut trace = Trace {
        db: p.app.store.clone(),
        began: Instant::now(),
        event: UsageEvent {
            id: uuid::Uuid::new_v4().to_string(),
            identity: None,
            revision: None,
            deployment: None,
            model: None,
            route: path.clone(),
            status: 500,
            reason: None,
            input: None,
            output: None,
            cached: None,
            ttft_us: None,
            reasoning_us: None,
            content_us: None,
            finishes: Default::default(),
            decode_us: None,
            duration_ms: 0,
        },
    };
    let auth = p.app.store.identify(key, scope);
    let (who, rev, c) = match auth {
        Ok(Some(v)) => v,
        Ok(None) => return trace.reject(StatusCode::UNAUTHORIZED, "invalid_api_key"),
        Err(_) => {
            return trace.reject(
                StatusCode::SERVICE_UNAVAILABLE,
                "credential_store_unavailable",
            )
        }
    };
    trace.event.identity = Some(who);
    trace.event.revision = Some(rev);
    trace.event.deployment = c["deployment"].as_str().map(String::from);
    trace.event.model = c["model"].as_str().map(String::from);
    let mut response = if path.ends_with("/models") {
        Json(json!({"object":"list","data":[{"id":c["model"],"object":"model","owned_by":"workspace"}]})).into_response()
    } else if !path.ends_with("/completions") {
        let doc = workspace_release::document(&p.app, &c, rev).await;
        Json(if path.ends_with(".json") {
            workspace_release::openapi(&doc)
        } else {
            doc
        })
        .into_response()
    } else {
        let size = match p.app.store.setting("active_gateway") {
            Ok(v) => v["data"]["config"]["request_body_mib"]
                .as_u64()
                .unwrap_or(64),
            Err(_) => return trace.reject(StatusCode::SERVICE_UNAVAILABLE, "gateway_unavailable"),
        };
        let bytes = match axum::body::to_bytes(
            r.into_body(),
            if size == 0 {
                usize::MAX
            } else {
                (size as usize).saturating_mul(1024 * 1024)
            },
        )
        .await
        {
            Ok(b) => b,
            Err(_) => return trace.reject(StatusCode::PAYLOAD_TOO_LARGE, "request_too_large"),
        };
        #[derive(serde::Deserialize)]
        struct ModelRequest {
            model: String,
        }
        let request: ModelRequest = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => return trace.reject(StatusCode::BAD_REQUEST, "invalid_json"),
        };
        if c["model"] != request.model {
            return trace.reject(StatusCode::NOT_FOUND, "model_not_authorized");
        }
        let permit = match p.app.gate.clone().try_read_owned() {
            Ok(v) => v,
            Err(_) => return trace.reject(StatusCode::SERVICE_UNAVAILABLE, "instance_busy"),
        };
        let (host, port) = match target(&p.app, &c).await {
            Ok(v) => v,
            Err(e) => return trace.reject(StatusCode::SERVICE_UNAVAILABLE, e),
        };
        return match upstream(host, port, bytes).await {
            Ok(resp) => relay(resp, trace, permit),
            Err(_) => trace.reject(StatusCode::BAD_GATEWAY, "upstream_unavailable"),
        };
    };
    trace.event.status = response.status().as_u16();
    response
        .headers_mut()
        .insert("x-request-id", trace.event.id.parse().unwrap());
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}
async fn upstream(
    host: &str,
    port: u16,
    bytes: Bytes,
) -> Result<hyper::Response<hyper::body::Incoming>, Box<dyn std::error::Error + Send + Sync>> {
    let stream = tokio::net::TcpStream::connect((host, port)).await?;
    let (mut sender, conn) =
        hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream)).await?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let req = hyper::Request::post("/v1/chat/completions")
        .header(header::HOST, format!("{host}:{port}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(bytes))?;
    Ok(sender.send_request(req).await?)
}
struct Capture {
    bytes: Vec<u8>,
    skip: bool,
    sse: bool,
    multiple_choices: bool,
}
fn has_output(delta: &Value) -> bool {
    let text = |v: &Value| v.as_str().is_some_and(|s| !s.is_empty());
    let function = |v: &Value| text(&v["name"]) || text(&v["arguments"]);
    ["content", "reasoning_content", "reasoning", "refusal"]
        .iter()
        .any(|k| text(&delta[*k]))
        || function(&delta["function_call"])
        || delta["tool_calls"]
            .as_array()
            .is_some_and(|calls| calls.iter().any(|c| function(&c["function"])))
}
impl Capture {
    fn chunk(&mut self, b: &[u8], t: &mut Trace) {
        if self.sse {
            let arrived = t.began.elapsed().as_micros() as u64;
            for part in b.split_inclusive(|c| *c == b'\n') {
                self.append(part);
                if part.ends_with(b"\n") {
                    if !self.skip {
                        if let Some(v) = self.bytes.strip_prefix(b"data:") {
                            if let Ok(v) = serde_json::from_slice(v) {
                                t.tokens(&v);
                                if let Some(choices) = v["choices"].as_array() {
                                    self.multiple_choices |= choices.len() > 1
                                        || choices
                                            .iter()
                                            .any(|c| c["index"].as_u64().unwrap_or(0) > 0);
                                    for delta in choices.iter().map(|c| &c["delta"]) {
                                        if ["reasoning", "reasoning_content"].iter().any(|k| {
                                            delta[*k].as_str().is_some_and(|v| !v.is_empty())
                                        }) {
                                            t.event.reasoning_us.get_or_insert(arrived);
                                        }
                                        if delta["content"].as_str().is_some_and(|v| !v.is_empty())
                                        {
                                            t.event.content_us.get_or_insert(arrived);
                                        }
                                    }
                                    if choices.iter().any(|c| has_output(&c["delta"])) {
                                        let first = *t.event.ttft_us.get_or_insert(arrived);
                                        if arrived > first {
                                            t.event.decode_us = Some(arrived - first);
                                        }
                                    }
                                    if self.multiple_choices {
                                        t.event.decode_us = None;
                                    }
                                }
                            }
                        }
                    }
                    self.bytes.clear();
                    self.skip = false;
                }
            }
        } else {
            self.append(b)
        }
    }
    fn append(&mut self, b: &[u8]) {
        if !self.skip && self.bytes.len() + b.len() <= 8 * 1024 * 1024 {
            self.bytes.extend_from_slice(b)
        } else {
            self.skip = true;
            self.bytes.clear()
        }
    }
}
fn relay(
    response: hyper::Response<hyper::body::Incoming>,
    mut trace: Trace,
    permit: OwnedRwLockReadGuard<()>,
) -> Response {
    let status = response.status();
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)
        .cloned()
        .unwrap_or_else(|| "application/json".parse().unwrap());
    let capture = Capture {
        multiple_choices: false,
        bytes: vec![],
        skip: false,
        sse: mime
            .to_str()
            .is_ok_and(|v| v.starts_with("text/event-stream")),
    };
    let id = trace.event.id.clone();
    trace.event.status = 499;
    trace.event.reason = Some("client_disconnected".into());
    let source = Body::new(response.into_body()).into_data_stream();
    let stream = stream::unfold(
        (source, capture, trace, permit),
        move |(mut source, mut capture, mut trace, permit)| async move {
            match source.next().await {
                Some(Ok(b)) => {
                    capture.chunk(&b, &mut trace);
                    Some((Ok::<_, axum::Error>(b), (source, capture, trace, permit)))
                }
                Some(Err(e)) => {
                    trace.event.status = 502;
                    trace.event.reason = Some("upstream_disconnected".into());
                    Some((Err(e), (source, capture, trace, permit)))
                }
                None => {
                    if trace.event.status != 502 {
                        trace.event.status = status.as_u16();
                        trace.event.reason =
                            (!status.is_success()).then(|| format!("upstream_{}", status.as_u16()));
                    }
                    if !capture.sse && !capture.skip {
                        if let Ok(v) = serde_json::from_slice(&capture.bytes) {
                            trace.tokens(&v)
                        }
                    }
                    None
                }
            }
        },
    );
    let mut out = (status, Body::from_stream(stream)).into_response();
    out.headers_mut().insert(header::CONTENT_TYPE, mime);
    out.headers_mut()
        .insert("x-request-id", id.parse().unwrap());
    out
}
