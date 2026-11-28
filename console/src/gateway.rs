//! Enterprise ingress owns TLS/auth only; it never starts an inference engine.
use crate::{command::execute, config::Config};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
};
use tokio::{
    process::{Child, Command},
    sync::Mutex,
};
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct GatewayConfig {
    pub domain: String,
    pub connections_per_ip: u16,
    pub worker_connections: u32,
    pub read_timeout_seconds: u32,
    pub request_body_mib: u32,
    pub workspace_scope: String,
    pub bind_ip: String,
    pub port: u16,
    pub allowed_cidrs: Vec<String>,
    pub tls_mode: String,
    pub cert_file: String,
    pub key_file: String,
    pub ca_file: String,
}
impl Default for GatewayConfig {
    fn default() -> Self {
        Self {
            connections_per_ip: 0,
            worker_connections: 4096,
            read_timeout_seconds: 3600,
            request_body_mib: 64,
            domain: "localhost".into(),
            workspace_scope: String::new(),
            bind_ip: "127.0.0.1".into(),
            port: 18443,
            allowed_cidrs: vec!["127.0.0.1/32".into()],
            tls_mode: "self_signed".into(),
            cert_file: String::new(),
            key_file: String::new(),
            ca_file: String::new(),
        }
    }
}
impl GatewayConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.worker_connections == 0
            || self.read_timeout_seconds == 0
            || self.read_timeout_seconds > 2147483
            || self.request_body_mib > 2047
        {
            return Err("请检查连接容量、空闲超时和请求体上限".into());
        }
        if self.workspace_scope.len() > 100
            || !self
                .workspace_scope
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        {
            return Err("模型 API 入口标识无效".into());
        }
        if self.domain.is_empty()
            || self.domain.len() > 253
            || !self
                .domain
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        {
            return Err("域名格式错误".into());
        }
        self.bind_ip
            .parse::<std::net::Ipv4Addr>()
            .map_err(|_| "监听地址必须是 IPv4")?;
        if crate::services::enabled() && [8443, 8765, 18765].contains(&self.port) {
            return Err("业务端口与控制台或接入组件保留端口冲突".into());
        }
        if self.port < 1024 {
            return Err("使用 ≥1024 的非特权网关端口".into());
        }
        if self.allowed_cidrs.is_empty() {
            return Err("至少填写一个来源网段".into());
        }
        for cidr in &self.allowed_cidrs {
            let (ip, n) = cidr.split_once('/').ok_or("来源网段需要 CIDR 格式")?;
            ip.parse::<std::net::Ipv4Addr>()
                .map_err(|_| "来源网段需 IPv4")?;
            if n.parse::<u8>().map_err(|_| "网段掩码错误")? > 32 {
                return Err("网段掩码错误".into());
            }
        }
        if !["self_signed", "enterprise"].contains(&self.tls_mode.as_str()) {
            return Err("未知证书模式".into());
        }
        if self.tls_mode == "self_signed" && self.bind_ip != "127.0.0.1" {
            return Err("自签测试证书只允许回环地址；非回环监听请导入 CA 证书".into());
        }
        if self.tls_mode == "enterprise" {
            if [&self.cert_file, &self.key_file, &self.ca_file]
                .iter()
                .any(|p| p.is_empty())
            {
                return Err("尚未配置证书，请进入「证书管理」上传并校验证书".into());
            }
            for p in [&self.cert_file, &self.key_file, &self.ca_file] {
                if !Path::new(p).is_absolute() {
                    return Err("证书、私钥、CA 必须是服务器绝对路径".into());
                }
            }
        }
        Ok(())
    }
}
struct Live {
    child: Child,
    config: GatewayConfig,
    model: Option<Config>,
}
#[derive(Clone)]
pub struct Gateway {
    pub dir: PathBuf,
    live: Arc<Mutex<Option<Live>>>,
}
impl Gateway {
    pub fn new(data: &Path) -> Self {
        Self {
            dir: data.join("gateway"),
            live: Arc::new(Mutex::new(None)),
        }
    }
    pub async fn running(&self) -> Result<bool, String> {
        if crate::gateway_container::name().is_some() {
            return crate::gateway_container::running(self).await;
        }
        let mut l = self.live.lock().await;
        if let Some(p) = l.as_mut() {
            return Ok(p.child.try_wait().map_err(|e| e.to_string())?.is_none());
        }
        Ok(false)
    }
    pub async fn matches(&self, c: &GatewayConfig, m: &Config) -> Result<(), String> {
        if crate::gateway_container::name().is_some() {
            return crate::gateway_container::matches(self, c, m).await;
        }
        let mut l = self.live.lock().await;
        let p = l.as_mut().ok_or("网关未启动")?;
        if p.child.try_wait().map_err(|e| e.to_string())?.is_some()
            || &p.config != c
            || p.model.as_ref() != Some(m)
        {
            return Err("网关配置与当前模型不匹配，请重新启动网关".into());
        }
        Ok(())
    }
    pub fn verification_token(&self) -> Result<String, String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        crate::private_file(&self.dir.join("verification.token")).map_err(|e| e.to_string())
    }
    pub fn cert(&self) -> PathBuf {
        self.dir.join("server.pem")
    }
    pub(crate) async fn openssl(&self, args: Vec<String>) -> Result<String, String> {
        let mut c = Command::new("openssl");
        c.args(args);
        execute(c, None, 30).await
    }
    pub async fn validate_certificates(&self, c: &GatewayConfig) -> Result<(), String> {
        self.validate_certificate_material(c, true).await
    }
    // Identity-free checking is used only to explain a failed validation, never to activate TLS.
    pub(crate) async fn validate_certificate_material(
        &self,
        c: &GatewayConfig,
        identity: bool,
    ) -> Result<(), String> {
        c.validate()?;
        let mut args = vec![
            "verify".into(),
            "-trusted".into(),
            c.ca_file.clone(),
            "-untrusted".into(),
            c.cert_file.clone(),
            "-purpose".into(),
            "sslserver".into(),
        ];
        if identity {
            args.push(
                if c.domain.parse::<std::net::IpAddr>().is_ok() {
                    "-verify_ip"
                } else {
                    "-verify_hostname"
                }
                .into(),
            );
            args.push(c.domain.clone());
        }
        args.push(c.cert_file.clone());
        self.openssl(args).await?;
        let a = self
            .openssl(vec![
                "x509".into(),
                "-in".into(),
                c.cert_file.clone(),
                "-pubkey".into(),
                "-noout".into(),
            ])
            .await?;
        let b = self
            .openssl(vec![
                "pkey".into(),
                "-in".into(),
                c.key_file.clone(),
                "-passin".into(),
                "pass:".into(),
                "-pubout".into(),
            ])
            .await?;
        if a.trim() != b.trim() {
            return Err("证书与私钥不匹配".into());
        }
        Ok(())
    }
    pub async fn prepare_start_certificates(&self, c: &GatewayConfig) -> Result<(), String> {
        if c.tls_mode == "self_signed" {
            let saved = fs::read(self.dir.join("certificate-config.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<GatewayConfig>(&bytes).ok());
            if saved.is_some_and(|old| old.tls_mode == c.tls_mode && old.domain == c.domain) {
                let material = GatewayConfig {
                    tls_mode: "enterprise".into(),
                    cert_file: self.cert().display().to_string(),
                    key_file: self.dir.join("server.key").display().to_string(),
                    ca_file: self.dir.join("ca.pem").display().to_string(),
                    ..c.clone()
                };
                if self.validate_certificates(&material).await.is_ok() {
                    fs::write(
                        self.dir.join("certificate-config.json"),
                        serde_json::to_vec(c).map_err(|e| e.to_string())?,
                    )
                    .map_err(|e| e.to_string())?;
                    return Ok(());
                }
            }
        }
        self.certificates(c).await
    }
    pub async fn certificates(&self, c: &GatewayConfig) -> Result<(), String> {
        c.validate()?;
        if self.running().await? {
            return Err("请先停止网关再修改证书".into());
        }
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        if c.tls_mode == "enterprise" {
            self.validate_certificates(c).await?;
            for (src, dst) in [
                (&c.cert_file, "server.pem"),
                (&c.key_file, "server.key"),
                (&c.ca_file, "ca.pem"),
            ] {
                fs::copy(src, self.dir.join(dst)).map_err(|e| e.to_string())?;
            }
        } else {
            self.openssl(vec![
                "req".into(),
                "-x509".into(),
                "-newkey".into(),
                "rsa:2048".into(),
                "-nodes".into(),
                "-days".into(),
                "7".into(),
                "-subj".into(),
                format!("/CN={}", c.domain),
                "-addext".into(),
                format!("subjectAltName=DNS:{},IP:127.0.0.1", c.domain),
                "-keyout".into(),
                self.dir.join("server.key").display().to_string(),
                "-out".into(),
                self.cert().display().to_string(),
            ])
            .await?;
            fs::copy(self.cert(), self.dir.join("ca.pem")).map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for name in ["server.key", "server.pem", "ca.pem"] {
                fs::set_permissions(self.dir.join(name), fs::Permissions::from_mode(0o600))
                    .map_err(|e| e.to_string())?;
            }
        }
        fs::write(
            self.dir.join("certificate-config.json"),
            serde_json::to_vec(c).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        self.verification_token()?;
        Ok(())
    }
    pub fn render(
        &self,
        c: &GatewayConfig,
        m: Option<&Config>,
        token: &str,
    ) -> Result<String, String> {
        c.validate()?;
        if m.is_some_and(|m| c.port == m.port) {
            return Err("网关端口和模型端口不能相同".into());
        }
        if !token.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
            return Err("无效工作站令牌".into());
        }
        let quote = |p: PathBuf| -> Result<String, String> {
            let s = p.display().to_string();
            if s.contains(['\n', '\r', '$', '"', '\\']) {
                return Err("状态路径含 Nginx 不支持的字符".into());
            }
            Ok(format!("\"{s}\""))
        };
        let bind = if std::env::var("PHYXI_GATEWAY_BRIDGE").as_deref() == Ok("1") {
            "0.0.0.0"
        } else {
            c.bind_ip.as_str()
        };
        let loopback_listener = if bind != "127.0.0.1" && bind != "0.0.0.0" {
            format!("listen 127.0.0.1:{} ssl;", c.port)
        } else {
            String::new()
        };
        let allows = c
            .allowed_cidrs
            .iter()
            .map(|v| format!("allow {v};"))
            .collect::<Vec<_>>()
            .join("\n");
        let per_ip = if c.connections_per_ip == 0 {
            String::new()
        } else {
            format!(
                "limit_conn clients {};\n   limit_conn_status 429;",
                c.connections_per_ip
            )
        };
        let zone = if per_ip.is_empty() {
            ""
        } else {
            "limit_conn_zone $binary_remote_addr zone=clients:1m;"
        };
        let (connections, timeout, body) = (
            c.worker_connections,
            c.read_timeout_seconds,
            c.request_body_mib,
        );
        let mut http_auth = "access_log off;".to_string();
        let mut verification_routes = String::new();
        if let Some(model) = m {
            http_auth.push_str(&format!(
                r#"
 map $http_authorization $client_allowed {{ default 0; "Bearer {token}" 1; }}"#
            ));
            let (upstream, upstream_port) = model.model_endpoint();
            verification_routes.push_str(&format!(
                r#"  location ~ ^/_verify/v1/(models|chat/completions)$ {{
   if ($client_allowed = 0) {{ return 401; }}
   rewrite ^/_verify(/v1/.*)$ $1 break;
   {per_ip}
   proxy_pass http://{upstream}:{upstream_port};
   proxy_set_header Authorization "";
   proxy_http_version 1.1;
   proxy_set_header Connection "";
   proxy_buffering off;
   proxy_read_timeout {timeout}s;
   proxy_send_timeout {timeout}s;
   send_timeout {timeout}s;
  }}
"#
            ));
        }
        let workspace_routes = if c.workspace_scope.is_empty() {
            String::new()
        } else {
            crate::workspace_provider::nginx(&self.dir, c, &per_ip)?
        };
        Ok(format!(
            r#"worker_processes auto;
pid {};
error_log {} warn;
events {{ worker_connections {connections}; }}
http {{
 {http_auth}
 client_body_temp_path {};
 proxy_temp_path {};
 {zone}
 server {{
  listen {}:{} ssl;
  {loopback_listener}
  server_name {};
  ssl_certificate {};
  ssl_certificate_key {};
  ssl_protocols TLSv1.2 TLSv1.3;
  allow 127.0.0.1;
  {allows}
  deny all;
  client_max_body_size {body}m;
{verification_routes}
{workspace_routes}
  location / {{ return 404; }}
 }}
}}
"#,
            quote(self.dir.join("nginx.pid"))?,
            quote(self.dir.join("error.log"))?,
            quote(self.dir.join("body"))?,
            quote(self.dir.join("proxy"))?,
            bind,
            c.port,
            c.domain,
            quote(self.cert())?,
            quote(self.dir.join("server.key"))?,
        ))
    }
    pub async fn start(&self, c: &GatewayConfig, m: Option<&Config>) -> Result<(), String> {
        if self.running().await? {
            return Err("网关已运行，请先停止".into());
        }
        let saved: GatewayConfig = serde_json::from_slice(
            &fs::read(self.dir.join("certificate-config.json")).map_err(|_| "请先准备证书")?,
        )
        .map_err(|e| e.to_string())?;
        if saved != *c {
            return Err("证书对应的配置已改变，请重新准备证书".into());
        }
        self.openssl(vec![
            "x509".into(),
            "-in".into(),
            self.cert().display().to_string(),
            "-checkend".into(),
            "0".into(),
            "-noout".into(),
        ])
        .await?;
        let text = self.render(c, m, &self.verification_token()?)?;
        if crate::gateway_container::name().is_some() {
            return crate::gateway_container::start(self, c, m, &text).await;
        }
        let path = self.dir.join("nginx.conf");
        fs::write(&path, text).map_err(|e| e.to_string())?;
        let binary = std::env::var("PHYXI_NGINX").unwrap_or("nginx".into());
        let mut test = Command::new(&binary);
        test.args([
            "-t",
            "-p",
            &self.dir.display().to_string(),
            "-c",
            &path.display().to_string(),
        ]);
        execute(test, None, 15).await?;
        let f = fs::File::create(self.dir.join("process.log")).map_err(|e| e.to_string())?;
        let child = Command::new(binary)
            .args([
                "-p",
                &self.dir.display().to_string(),
                "-c",
                &path.display().to_string(),
                "-g",
                "daemon off; master_process off;",
            ])
            .stdin(Stdio::null())
            .stdout(f.try_clone().map_err(|e| e.to_string())?)
            .stderr(f)
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| e.to_string())?;
        *self.live.lock().await = Some(Live {
            child,
            config: c.clone(),
            model: m.cloned(),
        });
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        if !self.running().await? {
            return Err("网关启动失败，检查 gateway/error.log".into());
        }
        Ok(())
    }
    pub async fn apply_config(&self, c: &GatewayConfig, m: Option<&Config>) -> Result<(), String> {
        if crate::gateway_container::name().is_none() {
            return Err("在线应用仅支持独立 Nginx 容器；原生测试请停止后重新启动网关".into());
        }
        if !self.running().await? {
            return Err("请先启动网关；在线应用只用于运行中的网关".into());
        }
        c.validate()?;
        let directory = self.dir.join(format!("tls-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).map_err(|e| e.to_string())?;
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
        let work = async {
            let sources = if c.tls_mode == "enterprise" {
                vec![
                    PathBuf::from(&c.cert_file),
                    PathBuf::from(&c.key_file),
                    PathBuf::from(&c.ca_file),
                ]
            } else {
                vec![
                    self.cert(),
                    self.dir.join("server.key"),
                    self.dir.join("ca.pem"),
                ]
            };
            for (src, name) in sources.iter().zip(["server.pem", "server.key", "ca.pem"]) {
                fs::copy(src, directory.join(name)).map_err(|e| e.to_string())?;
                fs::set_permissions(directory.join(name), fs::Permissions::from_mode(0o600))
                    .map_err(|e| e.to_string())?;
            }
            let mut candidate = c.clone();
            candidate.tls_mode = "enterprise".into();
            candidate.cert_file = directory.join("server.pem").display().to_string();
            candidate.key_file = directory.join("server.key").display().to_string();
            candidate.ca_file = directory.join("ca.pem").display().to_string();
            self.validate_certificates(&candidate).await?;
            let text = self
                .render(c, m, &self.verification_token()?)?
                .replace(
                    &format!("ssl_certificate \"{}\";", self.cert().display()),
                    &format!("ssl_certificate \"{}\";", candidate.cert_file),
                )
                .replace(
                    &format!(
                        "ssl_certificate_key \"{}\";",
                        self.dir.join("server.key").display()
                    ),
                    &format!("ssl_certificate_key \"{}\";", candidate.key_file),
                );
            crate::gateway_container::start(self, c, m, &text).await?;
            for name in ["server.pem", "server.key", "ca.pem"] {
                fs::copy(directory.join(name), self.dir.join(name)).map_err(|e| e.to_string())?;
                fs::set_permissions(self.dir.join(name), fs::Permissions::from_mode(0o600))
                    .map_err(|e| e.to_string())?;
            }
            fs::write(
                self.dir.join("certificate-config.json"),
                serde_json::to_vec(c).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        }
        .await;
        // Successful configurations reference this immutable directory. Keep it on ambiguous
        // post-reload failures as well; deleting it could break an already active certificate.
        work
    }
    pub async fn stop(&self) -> Result<(), String> {
        if crate::gateway_container::name().is_some() {
            return crate::gateway_container::stop(self).await;
        }
        let mut l = self.live.lock().await;
        if let Some(p) = l.as_mut() {
            if p.child.try_wait().map_err(|e| e.to_string())?.is_none() {
                p.child.kill().await.map_err(|e| e.to_string())?;
            }
        }
        *l = None;
        Ok(())
    }
    pub fn export(&self, c: &GatewayConfig, m: &Config) -> Result<PathBuf, String> {
        let dir = self.dir.join("client-export");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::copy(self.dir.join("ca.pem"), dir.join("company-ca.pem")).map_err(|e| e.to_string())?;
        match fs::remove_file(dir.join("workstation.token")) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => (),
        }
        fs::write(dir.join("endpoint.json"),serde_json::to_vec_pretty(&serde_json::json!({"base_url":format!("https://{}:{}/workspace/v1",c.domain,c.port),"model":m.model_name,"provider":"phyxi-enterprise"})).unwrap()).map_err(|e|e.to_string())?;
        let inputs = if m.verify_images {
            vec!["text", "image"]
        } else {
            vec!["text"]
        };
        let opencode = serde_json::json!({"providers":{"phyxi-enterprise":{"name":"PhyXi enterprise gateway","package":"@opencode/ai/providers/openai-compatible","settings":{"baseURL":format!("https://{}:{}/workspace/v1",c.domain,c.port),"apiKey":format!("{{env:{}}}", crate::catalog::DEFAULT_API_KEY_ENV)},"models":{(m.model_name.clone()):{"modelID":m.model_name,"name":m.model_name,"capabilities":{"tools":m.verify_tools,"input":inputs,"output":["text"]}}}}}});
        fs::write(
            dir.join("opencode-2.2.json"),
            serde_json::to_vec_pretty(&opencode).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
        }
        Ok(dir)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gateway_capacity_is_configurable() {
        let gateway = Gateway::new(&std::env::temp_dir());
        let model = crate::config::fixture();
        let mut config = GatewayConfig::default();
        let text = gateway.render(&config, Some(&model), "abc").unwrap();
        assert!(!text.contains("limit_conn clients"));
        config.connections_per_ip = 50;
        config.request_body_mib = 0;
        config.read_timeout_seconds = 86400;
        let text = gateway.render(&config, Some(&model), "abc").unwrap();
        assert!(
            text.contains("limit_conn clients 50;")
                && text.contains("proxy_read_timeout 86400s;")
                && text.contains("client_max_body_size 0m;")
        );
    }
    #[test]
    fn rejects_injection_and_public_test_tls() {
        let c = GatewayConfig {
            domain: "a;return 200".into(),
            ..GatewayConfig::default()
        };
        assert!(c.validate().is_err());
        let c = GatewayConfig {
            bind_ip: "0.0.0.0".into(),
            ..GatewayConfig::default()
        };
        assert!(c.validate().is_err());
    }
    #[test]
    fn private_gateway_routes_only_api() {
        let g = Gateway::new(Path::new("/tmp/phyxi"));
        let c = GatewayConfig::default();
        let m = crate::config::fixture();
        let s = g.render(&c, Some(&m), "abcd-1234").unwrap();
        assert!(s.contains("deny all;"));
        assert!(s.contains("return 401"));
        assert!(s.contains("proxy_buffering off;"));
        assert!(!s.contains("/api/config"));
    }
}
