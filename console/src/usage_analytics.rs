//! Aggregate the complete filtered set of inference requests independently of log pagination.
use crate::workspace_store::list;
use rusqlite::{Connection, Result, ToSql};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Grouping {
    Workspace,
    Model,
    Member,
    Key,
}

// Rank measured samples separately so non-streaming requests never enter TTFT percentiles.
fn latency(
    db: &Connection,
    filter: &str,
    bind: &[&dyn ToSql],
    dimension: &str,
) -> Result<Vec<Value>> {
    let sql=format!("WITH samples AS (SELECT {dimension} AS segment,duration_ms,ttft_us FROM request_timings {filter} AND status BETWEEN 200 AND 299),
      ranked AS (SELECT *,row_number() OVER(PARTITION BY segment ORDER BY duration_ms) dr,
      row_number() OVER(PARTITION BY segment ORDER BY ttft_us NULLS LAST) tr,
      count(*) OVER(PARTITION BY segment) dn,count(ttft_us) OVER(PARTITION BY segment) tn FROM samples)
      SELECT segment,count(*) AS samples,count(ttft_us) AS ttft_samples,
      max(CASE WHEN dr=(dn+1)/2 THEN duration_ms END) p50_ms,max(CASE WHEN dr=(95*dn+99)/100 THEN duration_ms END) p95_ms,
      max(CASE WHEN tr=(tn+1)/2 THEN ttft_us/1000.0 END) ttft_p50_ms,
      max(CASE WHEN tr=(95*tn+99)/100 THEN ttft_us/1000.0 END) ttft_p95_ms FROM ranked GROUP BY segment ORDER BY segment");
    list(db, &sql, bind)
}

pub fn aggregate(
    db: &Connection,
    filter: &str,
    bind: &[&dyn ToSql],
    since: i64,
    until: i64,
    group: Grouping,
) -> Result<Value> {
    let span = until.saturating_sub(since);
    let step = match span {
        ..=7200 => 60,
        7201..=172800 => 3600,
        172801..=31_622_400 => 86400,
        _ => 86400 * (span / 86400 / 365 + 1),
    };
    let filter = format!("{filter} AND route LIKE '%/chat/completions'");
    let metrics="count(*) AS requests, sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens,
        sum(cached_tokens) AS cached_tokens,
        count(CASE WHEN input_tokens IS NOT NULL AND output_tokens IS NOT NULL THEN 1 END) AS complete,
        avg(CASE WHEN status BETWEEN 200 AND 299 THEN ttft_us / 1000.0 END) AS avg_ttft_ms,
        count(CASE WHEN status BETWEEN 200 AND 299 THEN ttft_us END) AS ttft_samples,
        1000000.0*sum(CASE WHEN generation_tps IS NOT NULL THEN output_tokens-1 END)
          /sum(CASE WHEN generation_tps IS NOT NULL THEN decode_us END) AS generation_tps,
        count(generation_tps) AS tps_samples,
        count(CASE WHEN status BETWEEN 200 AND 299 THEN 1 END) AS successes";
    let totals = list(
        db,
        &format!("SELECT {metrics} FROM request_timings {filter}"),
        bind,
    )?;
    let mut total = totals[0].clone();
    let overall = latency(db, &filter, bind, "0")?.pop().unwrap_or_default();
    for key in ["p50_ms", "p95_ms", "ttft_p50_ms", "ttft_p95_ms"] {
        total[key] = overall[key].clone();
    }
    let lengths=latency(db,&filter,bind,"CASE WHEN input_tokens IS NULL THEN -1 WHEN input_tokens<1024 THEN 0 WHEN input_tokens<8192 THEN 1 WHEN input_tokens<32768 THEN 2 ELSE 3 END")?;
    let errors=list(db,&format!("SELECT CASE WHEN status=429 THEN 'rate_limit' WHEN status=499 THEN 'cancelled'
        WHEN status IN (408,504) THEN 'timeout' WHEN reason IN ('upstream_disconnected','upstream_unavailable') OR reason LIKE 'upstream_%' AND status>=500 THEN 'upstream'
        WHEN status>=500 THEN 'service' ELSE 'client' END AS category,count(*) AS requests FROM request_timings {filter} AND status NOT BETWEEN 200 AND 299 GROUP BY category"),bind)?;
    let bucket = format!("(time/{step})*{step}");
    let quantiles = latency(db, &filter, bind, &bucket)?
        .into_iter()
        .map(|r| (r["segment"].as_i64().unwrap_or_default(), r))
        .collect::<std::collections::BTreeMap<_, _>>();
    let mut buckets=list(db,&format!("SELECT {bucket} AS bucket, {metrics} FROM request_timings {filter} GROUP BY bucket ORDER BY bucket"),bind)?;
    for row in &mut buckets {
        let start = row["bucket"].as_i64().unwrap_or_default();
        let duration =
            (until.min(start.saturating_add(step - 1)) - since.max(start) + 1).max(1) as f64;
        for (key, metric, scale) in [
            ("rpm", "requests", 60.),
            ("input_rate", "input_tokens", 1.),
            ("output_rate", "output_tokens", 1.),
        ] {
            row[key] = json!(row[metric].as_f64().map(|n| n * scale / duration));
        }
        if let Some(q) = quantiles.get(&start) {
            for k in ["p50_ms", "p95_ms", "ttft_p50_ms", "ttft_p95_ms"] {
                row[k] = q[k].clone();
            }
        }
    }
    let (id, label) = match group {
        Grouping::Workspace => ("workspace", "workspace"),
        Grouping::Model => ("model", "model"),
        Grouping::Member => ("member", "COALESCE(member_name,member)"),
        Grouping::Key => ("key_id", "COALESCE(key_name,key_id)"),
    };
    let mut groups=list(db,&format!("SELECT {id} AS group_id, {label} AS label, {metrics} FROM request_timings {filter} GROUP BY {id}
        ORDER BY (COALESCE(sum(input_tokens),0)+COALESCE(sum(output_tokens),0)) DESC,requests DESC,{id}"),bind)?;
    let by_group = latency(db, &filter, bind, id)?
        .into_iter()
        .map(|r| (r["segment"].as_str().map(str::to_owned), r))
        .collect::<std::collections::BTreeMap<_, _>>();
    for row in &mut groups {
        if let Some(q) = by_group.get(&row["group_id"].as_str().map(str::to_owned)) {
            for k in ["p50_ms", "p95_ms", "ttft_p50_ms", "ttft_p95_ms"] {
                row[k] = q[k].clone();
            }
        }
    }
    Ok(
        json!({"since":since,"until":until,"step":step,"totals":total,"buckets":buckets,"groups":groups,"lengths":lengths,"errors":errors}),
    )
}
