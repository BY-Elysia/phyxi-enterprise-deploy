//! Normalize the inference listener's Prometheus exposition and retain recent interval samples.
use crate::{
    catalog::{Catalog, Deployment},
    native_inference::Mode,
    App, Result, Store,
};
use axum::{
    body::{to_bytes, Body},
    extract::{Path, Query, State},
    Json,
};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

// Metric labels may contain whitespace, including quoted model names. Read the sample after the label set.
fn parse(text: &str) -> Value {
    let mut raw = json!({});
    for line in text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let line = line.split(" # ").next().unwrap_or(line);
        let name = line.split(['{', ' ', '\t']).next().unwrap_or("");
        let tail = &line[name.len()..];
        let (labels, values) = if tail.starts_with('{') {
            let Some((l, v)) = tail.rsplit_once('}') else {
                continue;
            };
            (l, v)
        } else {
            ("", tail)
        };
        let Some(v) = values
            .split_whitespace()
            .next()
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|n| n.is_finite() && *n >= 0.)
        else {
            continue;
        };
        let key = match name {
            "vllm:num_requests_running"
            | "llamacpp:requests_processing"
            | "sglang:num_running_reqs" => "running",
            "vllm:num_requests_waiting"
            | "llamacpp:requests_deferred"
            | "sglang:num_queue_reqs" => "waiting",
            "vllm:kv_cache_usage_perc" | "vllm:gpu_cache_usage_perc" | "sglang:token_usage" => "kv",
            "vllm:generation_tokens_total"
            | "llamacpp:tokens_predicted_total"
            | "sglang:generation_tokens_total" => "output",
            "vllm:prompt_tokens_total"
            | "llamacpp:prompt_tokens_total"
            | "sglang:prompt_tokens_total" => "input",
            "vllm:num_preemptions_total" => "preemptions",
            "vllm:request_queue_time_seconds_bucket" => "queue",
            "vllm:request_prefill_time_seconds_bucket" => "prefill",
            "vllm:request_decode_time_seconds_bucket" => "decode",
            "vllm:time_to_first_token_seconds_bucket"
            | "sglang:time_to_first_token_seconds_bucket" => "ttft",
            "vllm:inter_token_latency_seconds_bucket"
            | "vllm:time_per_output_token_seconds_bucket"
            | "sglang:inter_token_latency_seconds_bucket" => "itl",
            "vllm:e2e_request_latency_seconds_bucket"
            | "sglang:e2e_request_latency_seconds_bucket" => "e2e",
            "vllm:prefix_cache_queries_total" => "cache_queries",
            "vllm:prefix_cache_hits_total" => "cache_hits",
            "llamacpp:prompt_seconds_total" => "prompt_seconds",
            "llamacpp:tokens_predicted_seconds_total" => "generation_seconds",
            "llamacpp:prompt_tokens_cached_total" => "cached_tokens",
            "llamacpp:spec_decode_num_draft_tokens_total"
            | "vllm:spec_decode_num_draft_tokens_total" => "draft_tokens",
            "llamacpp:spec_decode_num_accepted_tokens_total"
            | "vllm:spec_decode_num_accepted_tokens_total" => "accepted_drafts",
            _ => continue,
        };
        if name.ends_with("_bucket") {
            let Some(bound) = labels.trim_start_matches('{').split(',').find_map(|pair| {
                pair.trim()
                    .strip_prefix("le=\"")
                    .and_then(|v| v.strip_suffix('"'))
            }) else {
                continue;
            };
            if bound != "+Inf" && !bound.parse::<f64>().is_ok_and(|n| n.is_finite() && n >= 0.) {
                continue;
            }
            raw[key][bound] = json!(raw[key][bound].as_f64().unwrap_or(0.) + v);
        } else if key == "kv" {
            raw[key] = json!(raw[key].as_f64().unwrap_or(0.).max(v));
        } else {
            raw[key] = json!(raw[key].as_f64().unwrap_or(0.) + v);
        }
    }
    raw
}
fn delta(current: &Value, previous: &Value) -> Option<f64> {
    let n = current.as_f64()? - previous.as_f64()?;
    (n >= 0.).then_some(n)
}
fn interval_ratio(current: &Value, previous: &Value, num: &str, den: &str) -> Option<f64> {
    let denominator = delta(&current[den], &previous[den])?;
    let numerator = delta(&current[num], &previous[num])?;
    (denominator > 0.).then(|| numerator / denominator)
}
fn histogram_p95(current: &Value, previous: &Value) -> Option<f64> {
    let buckets = current.as_object()?;
    if previous.as_object()?.len() != buckets.len() {
        return None;
    }
    let count = delta(&current["+Inf"], &previous["+Inf"])?;
    if count <= 0. {
        return None;
    }
    let mut bins = Vec::new();
    for (key, value) in buckets.iter().filter(|(k, _)| k.as_str() != "+Inf") {
        bins.push((key.parse::<f64>().ok()?, delta(value, &previous[key])?));
    }
    bins.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (mut lower, mut prev) = (0., 0.);
    for (upper, n) in bins {
        if n < prev || n > count {
            return None;
        }
        if n >= 0.95 * count && n > prev {
            return Some(1000. * (lower + (upper - lower) * (0.95 * count - prev) / (n - prev)));
        }
        lower = upper;
        prev = n;
    }
    None // The 95th percentile is in the unbounded bucket.
}

async fn fetch(host: &str, port: u16) -> std::result::Result<Value, String> {
    let read = async {
        let tcp = tokio::net::TcpStream::connect((host, port))
            .await
            .map_err(|e| e.to_string())?;
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(tcp))
                .await
                .map_err(|e| e.to_string())?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let req = hyper::Request::get("/metrics")
            .header("Host", format!("{host}:{port}"))
            .body(Body::empty())
            .map_err(|e| e.to_string())?;
        let response = sender.send_request(req).await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("引擎 /metrics 返回 {}", response.status()));
        }
        let bytes = to_bytes(Body::new(response.into_body()), 4 * 1024 * 1024)
            .await
            .map_err(|e| e.to_string())?;
        let raw = parse(std::str::from_utf8(&bytes).map_err(|_| "指标格式无效")?);
        if raw == json!({}) {
            return Err("引擎未提供受支持的指标".to_owned());
        }
        Ok(raw)
    };
    tokio::time::timeout(Duration::from_secs(4), read)
        .await
        .map_err(|_| "读取引擎指标超时".to_string())?
}

impl Store {
    fn save_engine_sample(
        &self,
        id: &str,
        owner: &str,
        at: i64,
        raw: &Value,
        gpus: &Value,
    ) -> Result<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let previous:Option<(i64,String,String)>=tx.query_row("SELECT at_ms,owner,raw FROM engine_samples WHERE deployment=? ORDER BY at_ms DESC LIMIT 1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        let mut sample = json!({"unix":at/1000,"owner":owner,"running":raw["running"],"waiting":raw["waiting"],"kv_percent":raw["kv"].as_f64().map(|n|100.*n),"gpus":gpus});
        if let Some((then, _, text)) = previous.filter(|(_, old, _)| old == owner) {
            let elapsed = at - then;
            if elapsed < 5000 {
                return Ok(());
            }
            if elapsed <= 60_000 {
                let prev: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                for (metric, key) in [
                    ("input", "input_tps"),
                    ("output", "output_tps"),
                    ("cached_tokens", "cached_tps"),
                    ("preemptions", "preemptions"),
                ] {
                    if let Some(n) = delta(&raw[metric], &prev[metric]) {
                        sample[key] = json!(if metric == "preemptions" {
                            n
                        } else {
                            1000. * n / elapsed as f64
                        });
                    }
                }
                for (key, num, den) in [
                    ("prefix_hit_percent", "cache_hits", "cache_queries"),
                    ("spec_accept_percent", "accepted_drafts", "draft_tokens"),
                ] {
                    if let Some(rate) = interval_ratio(raw, &prev, num, den).filter(|r| *r <= 1.) {
                        sample[key] = json!(100. * rate);
                    }
                }
                for (key, num, den) in [
                    ("prefill_active_tps", "input", "prompt_seconds"),
                    ("decode_active_tps", "output", "generation_seconds"),
                ] {
                    sample[key] = json!(interval_ratio(raw, &prev, num, den));
                }
                if let Some(n) = delta(&raw["e2e"]["+Inf"], &prev["e2e"]["+Inf"]) {
                    sample["requests_per_second"] = json!(1000. * n / elapsed as f64);
                }
                for key in ["queue", "prefill", "decode", "ttft", "itl", "e2e"] {
                    sample[format!("{key}_p95_ms")] = json!(histogram_p95(&raw[key], &prev[key]));
                }
            }
        }
        tx.execute("INSERT OR REPLACE INTO engine_samples(deployment,at_ms,owner,raw,sample) VALUES(?,?,?,?,?)",params![id,at,owner,raw.to_string(),sample.to_string()])?;
        tx.execute(
            "DELETE FROM engine_samples WHERE at_ms<?",
            [at - 86_400_000],
        )?;
        tx.commit()?;
        Ok(())
    }
}
fn assigned_gpus(snapshot: &Value, now: i64, selected: &[String]) -> Value {
    let sampled = snapshot["unix"].as_i64();
    let devices: Vec<_> = snapshot["gpus"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|g| {
            sampled.is_some_and(|at| (0..=30).contains(&(now - at)))
                && selected.iter().any(|id| g["uuid"] == id.as_str())
        })
        .map(|g| {
            let mut device = g.clone();
            device["sampled_unix"] = json!(sampled);
            device
        })
        .collect();
    json!(devices)
}
async fn collect(app: &App, requested: Option<&str>) -> std::result::Result<(), String> {
    // Observation must never reserve the lifecycle lock during a network call.
    if app.gate.try_read().is_err() {
        return Err("实例正在变更".into());
    }
    let state = app.runtime.status().await?;
    if state["state"] == "running" {
        if let Some(job) = state["job"].as_str() {
            let snap = app.store.setting(&format!("composition:{job}"))?;
            if let Some(id) = snap["id"]
                .as_str()
                .filter(|_| snap["kind"] == "deployments")
            {
                if requested.is_none_or(|r| r == id) {
                    let config = app.store.job_config(job)?;
                    let (host, port) = config.model_endpoint();
                    let raw = fetch(host, port).await;
                    let observed = app.runtime.status().await?;
                    if observed["state"] != "running" || observed["job"] != job {
                        return Err("采样期间实例已变更".into());
                    }
                    let now = now_ms();
                    let latest = app.store.monitor_latest()?;
                    let gpu = &latest["gpu"];
                    let devices = assigned_gpus(gpu, now / 1000, &config.gpu_uuids);
                    match raw {
                        Ok(metrics) => {
                            return app
                                .store
                                .save_engine_sample(id, job, now, &metrics, &devices)
                                .map_err(|e| e.1)
                        }
                        Err(reason) => {
                            if devices.as_array().is_some_and(|rows| !rows.is_empty()) {
                                app.store
                                    .save_engine_sample(id, job, now, &Value::Null, &devices)
                                    .map_err(|e| e.1)?;
                            }
                            return Err(reason);
                        }
                    }
                }
            }
        }
    }
    if let Some(id) = requested {
        let cat = Catalog::load(&app.store)?;
        let d: Deployment = cat.data("deployments", id)?;
        if d.mode == Mode::External {
            if let Some(job) = state["job"].as_str() {
                if app.store.job_config(job).is_ok_and(|c| c.port == d.port) {
                    return Err("此端口已由托管实例使用".into());
                }
            }
            crate::native_inference::probe(d.port, &d.model_name).await?;
            let raw = fetch("127.0.0.1", d.port).await?;
            let current = Catalog::load(&app.store)?;
            if current.get("deployments", id)?.revision != cat.get("deployments", id)?.revision
                || app.runtime.status().await?["job"] != state["job"]
            {
                return Err("采样期间实例已变更".into());
            }
            return app
                .store
                .save_engine_sample(
                    id,
                    &format!("external:{}:{}", d.port, d.model_name),
                    now_ms(),
                    &raw,
                    &json!([]),
                )
                .map_err(|e| e.1);
        }
    }
    Err("实例未运行".into())
}
pub fn start(app: App) {
    let managed = app.clone();
    tokio::spawn(async move {
        loop {
            let _ = collect(&managed, None).await;
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
    tokio::spawn(async move {
        loop {
            let external: Vec<_> = Catalog::load(&app.store)
                .ok()
                .and_then(|mut c| c.records.remove("deployments"))
                .into_iter()
                .flatten()
                .filter_map(|(id, record)| {
                    let d: Deployment = serde_json::from_value(record.data).ok()?;
                    (d.mode == Mode::External).then_some(id)
                })
                .collect();
            for id in external {
                let _ = collect(&app, Some(&id)).await;
            }
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
}
#[derive(serde::Deserialize)]
pub struct HistoryWindow {
    minutes: Option<u32>,
    since: Option<u64>,
}

pub async fn history(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(window): Query<HistoryWindow>,
) -> Result<Json<Value>> {
    let minutes = window.minutes.unwrap_or(60);
    if !(1..=1440).contains(&minutes) {
        return Err(String::from("时间范围应在 1 至 1440 分钟内").into());
    }
    Catalog::load(&app.store)?.get("deployments", &id)?;
    let error = collect(&app, Some(&id)).await.err();
    let db = app.store.0.lock().unwrap();
    let mut q = db.prepare(
        "SELECT sample FROM engine_samples WHERE deployment=?1 AND at_ms>=?2 ORDER BY at_ms",
    )?;
    let window_start = now_ms() / 1000 - i64::from(minutes) * 60;
    let since = window.since.unwrap_or(0).try_into().unwrap_or(i64::MAX);
    let samples = q
        .query_map(
            params![id, window_start.max(since).saturating_mul(1000)],
            |r| r.get::<_, String>(0),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let history: Vec<Value> = samples
        .iter()
        .filter_map(|s| serde_json::from_str(s).ok())
        .collect();
    Ok(Json(
        json!({"error":error,"samples":history,"minutes":minutes,"window_start":window_start}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rates_resets_and_assigned_gpu_samples() {
        let db = Store::open(std::path::Path::new(":memory:")).unwrap();
        let gpu = json!({"unix":5,"gpus":[{"uuid":"a","used_mib":123},{"uuid":"b","used_mib":9}]});
        let devices = vec![String::from("a")];
        let snapshot = assigned_gpus(&gpu, 12, &devices);
        assert_eq!(snapshot.as_array().unwrap().len(), 1);
        assert_eq!(snapshot[0]["sampled_unix"], 5);
        assert_eq!(assigned_gpus(&gpu, 36, &devices), json!([]));
        for (time, owner, count) in [
            (10_000, "a", 5),
            (20_000, "a", 105),
            (30_000, "a", 7),
            (40_000, "b", 15),
            (110_000, "b", 20),
        ] {
            db.save_engine_sample("d", owner, time, &json!({"output":count}), &snapshot)
                .map_err(|e| e.1)
                .unwrap();
        }
        let conn = db.0.lock().unwrap();
        let mut q = conn
            .prepare(
                "SELECT json_extract(sample,'$.output_tps') FROM engine_samples ORDER BY at_ms",
            )
            .unwrap();
        let actual = q
            .query_map([], |r| r.get::<_, Option<f64>>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(actual, [None, Some(10.), None, None, None]);
    }
    #[test]
    fn engine_latency_cache_and_completion_intervals() {
        let db = Store::open(std::path::Path::new(":memory:")).unwrap();
        for (n, hits, queries) in [(0, 10, 50), (1, 18, 60), (2, 18, 60), (3, 1, 2)] {
            let mut text = format!("vllm:prefix_cache_hits_total {hits}\nvllm:prefix_cache_queries_total {queries}\nsglang:token_usage 0.75\nsglang:num_running_reqs 2\n");
            for metric in [
                "sglang:time_to_first_token_seconds",
                "sglang:inter_token_latency_seconds",
                "vllm:e2e_request_latency_seconds",
            ] {
                for bound in ["0.1", "+Inf"] {
                    text.push_str(&format!("{metric}_bucket{{le=\"{bound}\"}} {}\n", 20 * n));
                }
            }
            db.save_engine_sample("d", "a", n * 10_000, &parse(&text), &json!([]))
                .map_err(|e| e.1)
                .unwrap();
        }
        let conn = db.0.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT sample FROM engine_samples ORDER BY at_ms")
            .unwrap();
        let rows: Vec<Value> = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|r| serde_json::from_str(&r.unwrap()).unwrap())
            .collect();
        assert_eq!(rows[1]["prefix_hit_percent"], 80.);
        assert_eq!(rows[1]["kv_percent"], 75.);
        assert_eq!(rows[1]["running"], 2.);
        assert_eq!(rows[1]["requests_per_second"], 2.);
        for key in ["ttft_p95_ms", "itl_p95_ms", "e2e_p95_ms"] {
            assert!((rows[1][key].as_f64().unwrap() - 95.).abs() < 1e-6);
            assert!(rows[0][key].is_null());
        }
        assert!(rows[2]["prefix_hit_percent"].is_null());
        assert!(rows[3]["prefix_hit_percent"].is_null());
    }
    #[test]
    fn llama_active_processing_rates_exclude_idle_time() {
        let before = parse("llamacpp:tokens_predicted_total 10\nllamacpp:tokens_predicted_seconds_total 1\nllamacpp:spec_decode_num_draft_tokens_total 5\nllamacpp:spec_decode_num_accepted_tokens_total 3");
        let after = parse("llamacpp:tokens_predicted_total 90\nllamacpp:tokens_predicted_seconds_total 3\nllamacpp:spec_decode_num_draft_tokens_total 15\nllamacpp:spec_decode_num_accepted_tokens_total 9");
        assert_eq!(
            interval_ratio(&after, &before, "output", "generation_seconds"),
            Some(40.)
        );
        assert_eq!(
            interval_ratio(&after, &before, "accepted_drafts", "draft_tokens"),
            Some(0.6)
        );
        assert_eq!(
            interval_ratio(&after, &after, "output", "generation_seconds"),
            None
        );
    }
    #[test]
    fn interval_queue_and_rates() {
        let raw=parse("vllm:num_requests_waiting{model_name=\"a b\"} 3\nvllm:request_queue_time_seconds_bucket{le=\"0.1\"} 9\nvllm:request_queue_time_seconds_bucket{le=\"1\"} 10\nvllm:request_queue_time_seconds_bucket{le=\"+Inf\"} 10");
        assert_eq!(raw["waiting"], 3.);
        assert!(
            (histogram_p95(&raw["queue"], &json!({"0.1":0,"1":0,"+Inf":0})).unwrap() - 550.).abs()
                < 1e-6
        );
        assert!(delta(&json!(2), &json!(3)).is_none());
        assert_eq!(
            parse("llamacpp:requests_deferred 0\nllamacpp:tokens_predicted_total 19")["output"],
            19.
        );
    }
}
