//! Fixed-revision public HF artifacts; only data files, never remote Python code.
use crate::{command::execute, config::Config, store::Store};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tokio::process::Command;
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub repo: String,
    pub revision: String,
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub file: String,
}
impl Source {
    pub fn validate(&self) -> Result<(), String> {
        if !self.endpoint.is_empty() {
            endpoint(&self.endpoint)?;
        }
        let parts: Vec<_> = self.repo.split('/').collect();
        if parts.len() != 2
            || parts.iter().any(|s| {
                s.is_empty()
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                    || *s == ".."
            })
        {
            return Err("模型仓库必须是 owner/name".into());
        }
        if self.revision.len() != 40 || !self.revision.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("模型版本必须是固定的 40 位 commit".into());
        }
        if !self.file.is_empty() && !safe_file(&self.file) {
            return Err("模型文件名不安全或不是允许的数据文件".into());
        }
        Ok(())
    }
}
fn safe_file(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('/')
        && s.split('/').all(|p| {
            !p.is_empty()
                && p != ".."
                && p != "."
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_ .".contains(&b))
        })
        && [
            ".json",
            ".safetensors",
            ".model",
            ".txt",
            ".tiktoken",
            ".jinja",
            ".gguf",
        ]
        .iter()
        .any(|e| s.ends_with(e))
}
pub fn destination(data: &Path, s: &Source) -> PathBuf {
    let root = data
        .join("models")
        .join(s.repo.replace('/', "--"))
        .join(&s.revision);
    if s.file.is_empty() {
        root
    } else {
        root.join(&s.file)
    }
}
fn hash(p: &Path) -> Result<String, String> {
    let mut f = fs::File::open(p).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut b = [0u8; 65536];
    loop {
        let n = f.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&b[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}
fn endpoint(value: &str) -> Result<&str, String> {
    let base = value.trim_end_matches('/');
    if !["https://huggingface.co", "https://hf-mirror.com"].contains(&base) {
        return Err("PHYXI_HF_ENDPOINT 仅支持 Hugging Face 官方站或 hf-mirror.com".into());
    }
    Ok(base)
}
pub fn source_endpoint(s: &Source) -> Result<String, String> {
    let configured = if s.endpoint.is_empty() {
        std::env::var("PHYXI_HF_ENDPOINT").unwrap_or_else(|_| "https://huggingface.co".into())
    } else {
        s.endpoint.clone()
    };
    Ok(endpoint(&configured)?.into())
}
/// Resolve only metadata; never fetch model blobs while saving a configuration.
pub async fn resolve(mut s: Source) -> Result<Source, String> {
    for base in ["https://huggingface.co/", "https://hf-mirror.com/"] {
        if let Some(path) = s.repo.strip_prefix(base) {
            s.repo = path.trim_end_matches('/').into();
            break;
        }
    }
    if s.revision.is_empty() {
        s.revision = "main".into();
    }
    s.endpoint = source_endpoint(&s)?;
    let requested = s.revision.clone();
    s.revision = "a".repeat(40);
    s.validate()?;
    s.revision = requested;
    if s.revision.len() == 40 && s.revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(s);
    }
    if s.revision.len() > 128
        || !s
            .revision
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err("模型版本需填写分支、标签或 commit".into());
    }
    let base = source_endpoint(&s)?;
    let mut cmd = Command::new("curl");
    cmd.args([
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-time",
        "30",
        &format!("{base}/api/models/{}/revision/{}", s.repo, s.revision),
    ]);
    let v: Value =
        serde_json::from_str(&execute(cmd, None, 35).await?).map_err(|e| e.to_string())?;
    s.revision = v["sha"].as_str().ok_or("模型来源未返回固定版本")?.into();
    s.validate()?;
    Ok(s)
}
pub fn readiness(path: &Path, source: Option<&Source>) -> Value {
    let local = if path.extension().is_some_and(|s| s == "gguf") {
        path.metadata().is_ok_and(|m| m.len() > 0)
    } else {
        path.join("config.json").is_file()
            && fs::read_dir(path).ok().is_some_and(|files| {
                files.filter_map(Result::ok).any(|f| {
                    f.path()
                        .extension()
                        .is_some_and(|s| s == "safetensors" || s == "bin")
                        && f.metadata().is_ok_and(|m| m.len() > 0)
                })
            })
    };
    let downloaded = source.is_none_or(|s| {
        let mut root = path.to_path_buf();
        for _ in Path::new(&s.file).components() {
            root.pop();
        }
        fs::read(root.join("phyxi-manifest.json"))
            .ok()
            .and_then(|v| serde_json::from_slice::<Value>(&v).ok())
            .is_some_and(|v| {
                v["source"]["repo"] == s.repo
                    && v["source"]["revision"] == s.revision
                    && v["files"].as_array().is_some_and(|files| {
                        !files.is_empty()
                            && files.iter().all(|f| {
                                f["file"].as_str().is_some_and(|name| {
                                    safe_file(name)
                                        && root.join(name).metadata().is_ok_and(|m| {
                                            m.is_file() && Some(m.len()) == f["bytes"].as_u64()
                                        })
                                })
                            })
                    })
            })
    });
    json!({"ready":local&&downloaded,"path":path,"detail":if local&&downloaded{"本地文件已准备，可进入部署；模型兼容性以启动验收为准"}else{"权重尚未准备完整，请先下载或提供完整本地模型路径"}})
}
pub async fn metadata(s: &Source) -> Result<Value, String> {
    let base = source_endpoint(s)?;
    let mut cmd = Command::new("curl");
    cmd.args([
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--max-time",
        "60",
        &format!(
            "{base}/api/models/{}/revision/{}?blobs=true",
            s.repo, s.revision
        ),
    ]);
    let metadata = execute(cmd, None, 65).await?;
    let meta: Value = serde_json::from_str(&metadata).map_err(|e| e.to_string())?;
    if meta["sha"].as_str() != Some(s.revision.as_str()) {
        return Err("仓库返回的 revision 不匹配".into());
    }
    Ok(meta)
}
pub fn estimate(meta: &Value, s: &Source) -> Option<u64> {
    meta["siblings"]
        .as_array()?
        .iter()
        .filter(|f| {
            f["rfilename"]
                .as_str()
                .is_some_and(|n| safe_file(n) && (s.file.is_empty() || s.file == n))
        })
        .try_fold(0u64, |sum, f| sum.checked_add(file_size(f)?))
}
pub async fn download(
    data: &Path,
    c: &Config,
    id: &str,
    store: Arc<Store>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let s = c.source.as_ref().ok_or("请先填写模型来源")?;
    store.set_setting(
        &format!("progress:{id}"),
        &json!({"kind":"weights","phase":"正在获取模型文件清单"}),
    )?;
    s.validate()?;
    let configured = source_endpoint(s)?;
    let base = configured.as_str();
    store.event(
        id,
        &format!("模型下载源：{base}；仍校验固定 revision 与 LFS SHA256"),
    )?;
    let directory = crate::download_storage::root_for(Path::new(&c.model_path), s)?;
    if directory != data.join("models")
        && !crate::catalog::Catalog::load(&store)?.model_path_registered(Path::new(&c.model_path))
        && {
            let saved = store.config()?;
            saved.model_path != c.model_path || saved.source.as_ref() != Some(s)
        }
    {
        return Err("下载路径与来源不匹配".into());
    }
    let meta = tokio::select! {
        result=metadata(s)=>result?,
        _=wait_cancel(&cancel)=>return Err("任务已取消".into()),
    };
    let files: Vec<_> = meta["siblings"]
        .as_array()
        .ok_or("缺少模型文件清单")?
        .iter()
        .filter(|f| {
            f["rfilename"]
                .as_str()
                .is_some_and(|n| safe_file(n) && (s.file.is_empty() || s.file == n))
        })
        .collect();
    if files.is_empty() || files.len() > 512 {
        return Err("下载文件数量无效（最多512）".into());
    }
    let root = directory.join(s.repo.replace('/', "--")).join(&s.revision);
    for ancestor in root.ancestors() {
        if fs::symlink_metadata(ancestor).is_ok_and(|m| m.file_type().is_symlink())
            && ancestor.starts_with(&directory)
        {
            return Err("下载目录含符号链接".into());
        }
    }
    if directory != data.join("models") {
        if !directory.is_dir() || !crate::model_storage::model_location(data, &directory) {
            return Err("下载磁盘不可用".into());
        }
        crate::download_storage::check_destination(&root)?;
    }
    // Only new platform-owned revision directories inherit the native reader group.
    fs::create_dir_all(root.parent().ok_or("下载根目录无效")?).map_err(|e| e.to_string())?;
    match fs::create_dir(&root) {
        Ok(()) => {
            if let Some(gid) = crate::native_inference::weight_group()? {
                use std::os::unix::fs::PermissionsExt;
                std::os::unix::fs::chown(&root, None, Some(gid)).map_err(|e| e.to_string())?;
                fs::set_permissions(&root, fs::Permissions::from_mode(0o2750))
                    .map_err(|e| e.to_string())?;
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && root.is_dir() => {}
        Err(e) => return Err(e.to_string()),
    }
    let total = files
        .iter()
        .map(|f| file_size(f))
        .collect::<Option<Vec<_>>>()
        .and_then(|v| v.into_iter().try_fold(0u64, |a, b| a.checked_add(b)));
    let mut completed = 0u64;
    let mut manifest = vec![];
    for (index, f) in files.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return Err("任务已取消".into());
        }
        let name = f["rfilename"].as_str().unwrap();
        let target = root.join(name);
        if directory != data.join("models") {
            crate::download_storage::check_destination(&target)?;
            crate::download_storage::check_destination(&target.with_extension("phyxi-part"))?;
        }
        // Refuse symlinks anywhere below the trusted state directory.
        let mut p = target.clone();
        while p != directory {
            if fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err("模型目录含符号链接，拒绝下载".into());
            }
            if !p.pop() {
                return Err("模型目录越界".into());
            }
        }
        fs::create_dir_all(target.parent().unwrap()).map_err(|e| e.to_string())?;
        store.update(
            id,
            "running",
            &format!("权重文件 {}/{}：{name}", index + 1, files.len()),
        )?;
        store.set_setting(&format!("progress:{id}"), &json!({"kind":"weights","source":base,"file":name,"file_index":index+1,"file_total":files.len(),"phase":"下载当前文件","bytes_ready":completed,"bytes_total":total,"file_bytes":0,"file_size":file_size(f),"files_completed":index}))?;
        let expected = f["lfs"]["sha256"].as_str();
        if !target.exists() || expected.is_none() || hash(&target)?.as_str() != expected.unwrap() {
            let partial = target.with_extension("phyxi-part");
            if fs::symlink_metadata(&partial).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err("下载临时文件为符号链接".into());
            }
            let timeout = crate::limits::positive("PHYXI_WEIGHT_FILE_TIMEOUT_SECONDS", 7200)?;
            let mut cmd = Command::new("curl");
            cmd.args([
                "--fail",
                "--location",
                "--show-error",
                "--progress-bar",
                "--retry",
                "2",
                "--max-time",
                &timeout.to_string(),
                "--output",
            ])
            .arg(&partial)
            .arg(format!(
                "{base}/{}/resolve/{}/{}",
                s.repo,
                s.revision,
                name.replace(' ', "%20")
            ));
            let transfer = execute(cmd, Some((store.clone(), id.into())), timeout + 10);
            tokio::pin!(transfer);
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(1));
            let mut previous = (std::time::Instant::now(), 0u64);
            loop {
                tokio::select! {
                    result=&mut transfer=>{result?;break;},
                    _=wait_cancel(&cancel)=>return Err("任务已取消".into()),
                    _=interval.tick()=>{
                        let bytes=fs::metadata(&partial).map(|m|m.len()).unwrap_or(0);
                        let elapsed=previous.0.elapsed().as_secs_f64();
                        let speed=if elapsed>=0.5 {Some(bytes.saturating_sub(previous.1) as f64/elapsed)} else {None};
                        update_progress(&store,id,completed,bytes,index,speed,"下载当前文件")?;
                        previous=(std::time::Instant::now(),bytes);
                    }
                }
            }
            update_progress(
                &store,
                id,
                completed,
                fs::metadata(&partial).map_err(|e| e.to_string())?.len(),
                index,
                None,
                "校验当前文件",
            )?;
            if let Some(expected) = expected {
                if hash(&partial)? != expected {
                    return Err(format!("文件 SHA256 不匹配：{name}"));
                }
            }
            fs::rename(&partial, &target).map_err(|e| e.to_string())?;
        }
        let size = fs::metadata(&target).map_err(|e| e.to_string())?.len();
        update_progress(
            &store,
            id,
            completed,
            size,
            index + 1,
            None,
            if index + 1 == files.len() {
                "全部文件已校验"
            } else {
                "当前文件已校验"
            },
        )?;
        completed = completed.saturating_add(size);
        manifest.push(json!({"file":name,"sha256":hash(&target)?,"bytes":fs::metadata(&target).map_err(|e|e.to_string())?.len()}));
    }
    if directory != data.join("models") {
        crate::download_storage::check_destination(&root.join("phyxi-manifest.json"))?;
    }
    fs::write(
        root.join("phyxi-manifest.json"),
        json!({"source":s,"endpoint":base,"files":manifest}).to_string(),
    )
    .map_err(|e| e.to_string())?;
    store.event(id, "权重准备完成，固定 revision 和逐文件 SHA256 已记录")
}
async fn wait_cancel(cancel: &AtomicBool) {
    while !cancel.load(Ordering::SeqCst) {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}
fn file_size(value: &Value) -> Option<u64> {
    value["lfs"]["size"]
        .as_u64()
        .or_else(|| value["size"].as_u64())
}
fn update_progress(
    store: &Store,
    id: &str,
    completed: u64,
    current: u64,
    files_completed: usize,
    speed: Option<f64>,
    phase: &str,
) -> Result<(), String> {
    let key = format!("progress:{id}");
    let mut p: crate::download_progress::Progress =
        serde_json::from_value(store.setting(&key)?).map_err(|e| e.to_string())?;
    p.file_bytes = current;
    p.files_completed = files_completed;
    p.bytes_ready = Some(completed.saturating_add(current));
    p.speed_bps = speed;
    p.phase = phase.into();
    if let Some(size) = p.file_size.filter(|s| *s > 0) {
        p.percent = Some((current as f64 / size as f64 * 100.0).min(100.0));
    }
    p.updated_unix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    store.set_setting(&key, &serde_json::to_value(p).map_err(|e| e.to_string())?)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn download_endpoint_is_explicit_and_bounded() {
        assert_eq!(
            endpoint("https://hf-mirror.com/10"),
            Err("PHYXI_HF_ENDPOINT 仅支持 Hugging Face 官方站或 hf-mirror.com".into())
        );
        assert_eq!(
            endpoint("https://hf-mirror.com/"),
            Ok("https://hf-mirror.com")
        );
        assert!(endpoint("http://huggingface.co").is_err());
        assert!(endpoint("https://hf-mirror.com@127.0.0.1").is_err());
    }
    #[test]
    fn filters_executable_and_traversal_files() {
        for s in [
            "../model.gguf",
            "/model.gguf",
            "model.py",
            "a/../../x.json",
            "a;curl.json",
        ] {
            assert!(!safe_file(s));
        }
        assert!(safe_file("tokenizer.json"));
        assert!(safe_file("weights/model-0001.safetensors"));
    }
}

#[cfg(test)]
mod source_tests {
    use super::*;
    #[tokio::test]
    async fn source_urls_are_normalized_without_downloading() {
        let s = resolve(Source {
            repo: "https://hf-mirror.com/Qwen/Qwen3-0.6B/".into(),
            revision: "a".repeat(40),
            endpoint: String::new(),
            file: String::new(),
        })
        .await
        .unwrap();
        assert_eq!(s.repo, "Qwen/Qwen3-0.6B");
        assert_eq!(
            s.endpoint,
            source_endpoint(&Source {
                endpoint: String::new(),
                ..s.clone()
            })
            .unwrap()
        );
        let mut invalid = s.clone();
        invalid.repo = "https://127.0.0.1/private".into();
        assert!(resolve(invalid).await.is_err());
        let mut invalid = s;
        invalid.endpoint = "https://huggingface.co@127.0.0.1".into();
        assert!(resolve(invalid).await.is_err());
    }
}

#[cfg(test)]
mod readiness_tests {
    use super::*;
    #[test]
    fn missing_manifest_shard_is_not_ready() {
        let dir = std::env::temp_dir().join(format!("phyxi-readiness-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("config.json"), "{}").unwrap();
        fs::write(dir.join("model.safetensors"), "x").unwrap();
        let source = Source {
            repo: "org/model".into(),
            revision: "a".repeat(40),
            endpoint: String::new(),
            file: String::new(),
        };
        fs::write(dir.join("phyxi-manifest.json"),json!({"source":source,"files":[{"file":"model.safetensors","bytes":1},{"file":"missing.safetensors","bytes":1}]}).to_string()).unwrap();
        assert_eq!(readiness(&dir, Some(&source))["ready"], false);
        fs::write(dir.join("missing.safetensors"), "x").unwrap();
        assert_eq!(readiness(&dir, Some(&source))["ready"], true);
        fs::remove_dir_all(dir).unwrap();
    }
}
