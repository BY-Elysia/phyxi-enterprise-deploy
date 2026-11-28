// The same definitions and units appear on both sides of the workspace gateway.
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
export const measurement = (value, unit) =>
  value == null ? "—" : number.format(value) + " " + unit;
export function performanceSummary(totals, { compact = false } = {}) {
  const section = document.createElement("section");
  section.className = "inference-performance";
  const heading = document.createElement("h3");
  heading.textContent = compact ? "请求质量" : "推理性能";
  const stats = document.createElement("dl");
  const success = totals.successes;
  for (const [label, value, n] of [
    [
      "平均首 Token 延迟",
      measurement(totals.avg_ttft_ms, "ms"),
      totals.ttft_samples,
    ],
    [
      "生成速度",
      measurement(totals.generation_tps, "Token/s"),
      totals.tps_samples,
    ],
    [
      "首 Token P50 / P95",
      measurement(totals.ttft_p50_ms, "ms") +
        " / " +
        measurement(totals.ttft_p95_ms, "ms"),
      totals.ttft_samples,
    ],
    ["总耗时 P50", measurement(totals.p50_ms, "ms"), success],
    ["总耗时 P95", measurement(totals.p95_ms, "ms"), success],
    [
      "请求成功率",
      measurement(
        totals.requests ? (100 * success) / totals.requests : null,
        "%",
      ),
      totals.requests,
    ],
  ]) {
    const item = document.createElement("div"),
      key = document.createElement("dt"),
      v = document.createElement("dd"),
      samples = document.createElement("small");
    key.textContent = label;
    v.textContent = value;
    samples.textContent = compact
      ? number.format(n)
      : number.format(n) + " 次样本";
    item.append(key, v, samples);
    stats.append(item);
  }
  const notes = document.createElement("details"),
    summary = document.createElement("summary"),
    p = document.createElement("p");
  summary.textContent = "指标口径";
  p.textContent =
    "首 Token 延迟从网关接到请求计至首个有效输出片段。生成速度取自成功且只返回一个候选结果的流式请求。用首个 Token 之后的输出 Token 总数，除以首末输出片段之间的累计秒数。总耗时 P95 表示 95% 的成功请求在此时间内结束。";
  notes.append(summary, p);
  const root = section.attachShadow({ mode: "open" }),
    css = document.createElement("style");
  css.textContent = `
    :host{display:block}h3{font-size:16px;margin:0 0 16px}
    dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:16px;margin:0}
    dt,small,details{font-size:12px;color:#606e7c}dd{font-size:21px;font-weight:620;margin:2px 0;font-variant-numeric:tabular-nums}
    details{margin-top:16px}summary{cursor:pointer;width:fit-content}p{max-width:68em;line-height:1.65;margin:8px 0 0}
  `;
  if (compact)
    css.textContent += `
    h3{margin-bottom:12px;color:#20364a}
    dl{display:block}.labels,dl>div{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto) 42px;align-items:baseline;gap:6px}.labels{padding:6px 0;font-size:11px;color:#617383;border-bottom:1px solid #dce5eb}.labels span:not(:first-child){text-align:right}dl>div{padding:13px 0;border-bottom:1px solid #e9eef2}
    dt{font-size:13px;color:#485b6d}dd{font-size:16px;line-height:1.3;color:#1f3546;margin:0;text-align:right}small{text-align:right;font-size:12px;font-variant-numeric:tabular-nums}
    details{margin-top:12px}
  `;
  root.append(css, heading);
  if (compact) {
    const labels = document.createElement("div");
    labels.className = "labels";
    for (const text of ["指标", "读数", "样本数"]) {
      const label = document.createElement("span");
      label.textContent = text;
      labels.append(label);
    }
    root.append(labels);
  }
  root.append(stats, notes);
  return section;
}
