//! Account sessions for the public HTTPS developer center. Inference credentials never authorize these operations.
use crate::{
    developer_store::{invalid_invite, unauthorized},
    workspace_release, App, Error, Result,
};
use argon2::{
    password_hash::{PasswordHash, PasswordVerifier},
    Argon2,
};
use axum::{
    body::to_bytes,
    extract::{Path, Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, LazyLock};
use tokio::sync::Semaphore;

const COOKIE: &str = "__Host-phyxi_developer";
static HASH_JOBS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| {
    Arc::new(Semaphore::new(
        std::thread::available_parallelism().map_or(1, |v| v.get().min(8)),
    ))
});
// The gateway supplies the ingress credential. Browsers additionally send a non-simple
// header for state changes. No cross-origin requests or CORS preflights are permitted.
fn cookie(h: &HeaderMap) -> &str {
    h.get(header::COOKIE)
        .and_then(|s| s.to_str().ok())
        .unwrap_or("")
        .split(';')
        .find_map(|s| {
            s.trim()
                .split_once('=')
                .filter(|(k, _)| *k == COOKIE)
                .map(|(_, v)| v)
        })
        .unwrap_or("")
}
fn with_cookie(value: &str, seconds: u32) -> Response {
    let mut r = Json(json!({"ok":true})).into_response();
    r.headers_mut().insert(
        header::SET_COOKIE,
        format!("{COOKIE}={value}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age={seconds}")
            .parse()
            .unwrap(),
    );
    r
}
#[derive(Deserialize)]
struct Login {
    login: String,
    password: String,
    activation: Option<String>,
}
async fn login(app: &App, b: Login) -> Result<Response> {
    let login = b.login.trim().to_owned();
    if login.is_empty()
        || login.len() > 160
        || login.chars().any(char::is_control)
        || b.password.len() > 256
    {
        return Err("登录名或密码格式无效".to_owned().into());
    }
    if let Some(ref invite) = b.activation {
        if !app.store.invitation_valid(invite)? {
            return Err(invalid_invite());
        }
    }
    let account = app.store.password_for_login(&login)?;
    if account.is_none() && b.activation.is_none() {
        return Err(unauthorized_login());
    }
    let permit = HASH_JOBS
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "登录繁忙，请稍后重试".into()))?;
    let (existing, hash) = tokio::task::spawn_blocking(move || -> Result<_> {
        let _permit = permit;
        if let Some((id, hash)) = account {
            let ok = PasswordHash::new(&hash).is_ok_and(|h| {
                Argon2::default()
                    .verify_password(b.password.as_bytes(), &h)
                    .is_ok()
            });
            if !ok {
                return Err(unauthorized_login());
            }
            Ok((Some(id), None))
        } else {
            if b.password.len() < 12 {
                return Err("新密码至少需要 12 字节".to_owned().into());
            }
            Ok((None, Some(crate::admin::hash_password(&b.password)?)))
        }
    })
    .await
    .map_err(|_| Error(StatusCode::INTERNAL_SERVER_ERROR, "密码验证失败".into()))??;
    let token = app.store.developer_signin(
        &login,
        existing.as_deref(),
        hash.as_deref(),
        b.activation.as_deref(),
    )?;
    Ok(with_cookie(&token, 8 * 3600))
}
fn unauthorized_login() -> Error {
    Error(StatusCode::UNAUTHORIZED, "账号或密码错误".into())
}
#[derive(Deserialize)]
struct Project {
    workspace: String,
    member: String,
}
#[derive(Deserialize)]
struct NewKey {
    workspace: String,
    member: String,
    #[serde(default)]
    label: String,
    digest: String,
    suffix: String,
}
fn parse<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes).map_err(|_| "请求格式无效".to_owned().into())
}
pub async fn handle(app: &App, r: Request) -> Result<Response> {
    let action = r.uri().path().rsplit('/').next().unwrap_or("").to_owned();
    let session = cookie(r.headers()).to_owned();
    if r.method() == Method::GET {
        if action != "me" {
            return Err(Error(StatusCode::METHOD_NOT_ALLOWED, "请使用 POST".into()));
        }
        let (account, login) = app.store.developer_identity(&session)?;
        return Ok(
            Json(json!({"login":login,"projects":app.store.developer_projects(&account)?}))
                .into_response(),
        );
    }
    if r.method() != Method::POST {
        return Err(Error(
            StatusCode::METHOD_NOT_ALLOWED,
            "请求方法不支持".into(),
        ));
    }
    if r.headers().get("x-phyxi-portal").is_none_or(|v| v != "1")
        || r.headers()
            .get("sec-fetch-site")
            .is_some_and(|v| v == "cross-site")
    {
        return Err(Error(StatusCode::FORBIDDEN, "请求来源无效".into()));
    }
    let bytes = to_bytes(r.into_body(), 8192)
        .await
        .map_err(|_| "请求过大".to_owned())?;
    if action == "login" {
        return login(app, parse(&bytes)?).await;
    }
    if action == "logout" {
        app.store.developer_logout(&session)?;
        return Ok(with_cookie("", 0));
    }
    let (account, _) = app.store.developer_identity(&session)?;
    let value = match action.as_str() {
        "usage" => {
            #[derive(Deserialize)]
            struct Usage {
                workspace: String,
                member: String,
                days: u8,
            }
            let p: Usage = parse(&bytes)?;
            app.store
                .developer_usage(&account, &p.member, &p.workspace, p.days)?
        }
        "project" => {
            let p: Project = parse(&bytes)?;
            app.store
                .developer_access(&account, &p.member, &p.workspace)?;
            let (rev, contract) = app.store.release(&p.workspace)?.ok_or_else(unauthorized)?;
            let doc = workspace_release::document(app, &contract, rev).await;
            app.store
                .developer_access(&account, &p.member, &p.workspace)?;
            let keys = app.store.member_keys(&p.workspace, Some(&p.member))?;
            json!({"doc":doc,"openapi":workspace_release::openapi(&doc),"keys":keys})
        }
        "create-key" => {
            let k: NewKey = parse(&bytes)?;
            app.store.developer_key(
                &account,
                &k.member,
                &k.workspace,
                &k.label,
                &k.digest,
                &k.suffix,
            )?
        }
        "revoke-key" => {
            #[derive(Deserialize)]
            struct Key {
                id: String,
            }
            let k: Key = parse(&bytes)?;
            app.store.developer_revoke(&account, &k.id)?;
            json!({"ok":true})
        }
        _ => return Err(Error(StatusCode::NOT_FOUND, "接口不存在".into())),
    };
    Ok(Json(value).into_response())
}

pub async fn activate_link(
    State(app): State<App>,
    Path((workspace, member)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let (_, c) = app
        .store
        .release(&workspace)?
        .ok_or("项目未发布".to_owned())?;
    let token = app.store.activation(&workspace, &member)?;
    Ok(Json(
        json!({"url":format!("{}#activate={token}",c["docs_url"].as_str().unwrap_or_default())}),
    ))
}
pub async fn teams(State(app): State<App>) -> Result<Json<Value>> {
    Ok(Json(json!(app.store.available_teams()?)))
}
pub async fn projects(State(app): State<App>, Path(team): Path<String>) -> Result<Json<Value>> {
    Ok(Json(json!(app.store.team_projects(&team)?)))
}
pub async fn grant(
    State(app): State<App>,
    Path((project, team)): Path<(String, String)>,
    method: Method,
) -> Result<Json<Value>> {
    app.store
        .grant_project(&project, &team, method == Method::PUT)?;
    Ok(Json(json!({"ok":true})))
}
