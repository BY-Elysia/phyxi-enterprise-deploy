import { performanceSummary, measurement } from "./performance.js";
// Token counts come directly from upstream usage. A missing counter is distinct from zero.
const tokenMetrics = [
  ["input_tokens", "输入 Token", "#326ecc"],
  ["output_tokens", "输出 Token", "#098079"],
  ["cached_tokens", "其中缓存命中", "#a3722d"],
];
const format = new Intl.NumberFormat("zh-CN");
const count = (n) => (n == null ? "暂无数据" : format.format(n));
function el(tag, text, cls) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (cls) element.className = cls;
  return element;
}
function dateLabel(epoch, step) {
  const iso = new Date(epoch * 1000).toISOString();
  return step >= 86400 ? iso.slice(0, 10) : iso.slice(5, 16).replace("T", " ");
}
function trend(data, metrics, title, missing = 0, columns = false) {
  const section = el("section", null, "usage-trend"),
    head = el("header");
  head.append(
    el("h3", title),
    el(
      "small",
      (data.step < 3600
        ? "每分钟"
        : data.step < 86400
          ? "每小时"
          : data.step === 86400
            ? "每天"
            : "每 " + data.step / 86400 + " 天") + " · UTC",
    ),
  );
  section.append(head);
  if (
    !data.totals.requests ||
    metrics.every(([key]) => !data.buckets.some((row) => row[key] != null))
  ) {
    section.append(
      el(
        "p",
        data.totals.requests
          ? "此时段缺少可用样本。"
          : "所选时段没有推理请求。",
        "usage-empty",
      ),
    );
    return section;
  }
  const first = Math.floor(data.since / data.step) * data.step,
    last = Math.floor(data.until / data.step) * data.step;
  const rows = new Map(data.buckets.map((b) => [b.bucket, b]));
  const buckets = [];
  for (let t = first; t <= last; t += data.step) buckets.push(t);
  const enabled = new Set(
    metrics
      .filter(([key]) => data.buckets.some((row) => row[key] != null))
      .map(([key]) => key),
  );
  const legend = el("div", null, "usage-legend"),
    yAxis = el("div", null, "usage-y"),
    plot = el("div", null, "usage-plot");
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 1000 180");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  plot.append(svg);
  const cursor = el("i", null, "usage-cursor");
  plot.append(cursor);
  const detail = el("output", null, "usage-values");
  const value = (t, key) => (rows.has(t) ? rows.get(t)[key] : missing);
  function fraction(index) {
    if (columns) return (index + 0.5) / buckets.length;
    return buckets.length === 1 ? 0.5 : index / (buckets.length - 1);
  }
  let position = buckets.length - 1;
  function inspect(index) {
    position = Math.max(0, Math.min(buckets.length - 1, index));
    cursor.style.left = 100 * fraction(position) + "%";
    const t = buckets[position];
    detail.textContent = [
      dateLabel(t, data.step),
      ...metrics
        .filter(([key]) => enabled.has(key))
        .map(([key, label]) => label + " " + count(value(t, key))),
    ].join("　");
    plot.setAttribute("aria-valuenow", position);
    plot.setAttribute("aria-valuetext", detail.textContent);
  }
  plot.tabIndex = 0;
  plot.setAttribute("role", "slider");
  plot.setAttribute("aria-label", "按时间查看" + title);
  plot.setAttribute("aria-valuemin", 0);
  plot.setAttribute("aria-valuemax", buckets.length - 1);
  plot.onpointermove = (e) => {
    const bounds = plot.getBoundingClientRect();
    const ratio = (e.clientX - bounds.left) / bounds.width;
    inspect(
      columns
        ? Math.floor(ratio * buckets.length)
        : Math.round(ratio * (buckets.length - 1)),
    );
  };
  plot.onkeydown = (e) => {
    const next = {
      ArrowLeft: position - 1,
      ArrowRight: position + 1,
      Home: 0,
      End: buckets.length - 1,
    }[e.key];
    if (next != null) {
      e.preventDefault();
      inspect(next);
    }
  };
  function draw() {
    svg.replaceChildren();
    yAxis.replaceChildren();
    const max = Math.max(
      1,
      ...data.buckets.flatMap((b) => [...enabled].map((key) => b[key] ?? 0)),
    );
    const ceiling = max < 4 ? 4 : Math.ceil(max / 4) * 4;
    for (let i = 4; i >= 0; i--)
      yAxis.append(el("span", format.format((ceiling * i) / 4)));
    const visible = metrics.filter(([key]) => enabled.has(key));
    const groupWidth = Math.min((1000 / buckets.length) * 0.78, 80);
    const barWidth = groupWidth / visible.length;
    for (const [series, [key, , color]] of visible.entries()) {
      let path = "",
        previous = false;
      for (const [i, t] of buckets.entries()) {
        const v = value(t, key);
        if (v == null) {
          previous = false;
          continue;
        }
        const x = 1000 * fraction(i),
          y = 178 - (176 * v) / ceiling;
        if (columns) {
          const left = x - groupWidth / 2 + barWidth * series;
          path += "M" + left + " 178V" + y + "h" + barWidth * 0.9 + "V178Z ";
          continue;
        }
        path += (previous ? "L" : "M") + x + " " + y + " ";
        previous = true;
        if (rows.has(t)) {
          const dot = document.createElementNS(ns, "circle");
          dot.setAttribute("cx", x);
          dot.setAttribute("cy", y);
          dot.setAttribute("r", 3);
          dot.setAttribute("fill", color);
          svg.append(dot);
        }
      }
      const line = document.createElementNS(ns, "path");
      line.setAttribute("d", path);
      line.setAttribute("stroke", columns ? "none" : color);
      line.setAttribute("fill", columns ? color : "none");
      line.setAttribute("stroke-width", 2);
      line.setAttribute("vector-effect", "non-scaling-stroke");
      svg.append(line);
    }
    inspect(position);
  }
  for (const [key, label, color] of metrics) {
    if (!enabled.has(key)) continue;
    const btn = el("button", label);
    btn.type = "button";
    btn.style.setProperty("--series", color);
    btn.setAttribute("aria-pressed", "true");
    btn.onclick = () => {
      if (enabled.has(key)) {
        if (enabled.size === 1) return;
        enabled.delete(key);
      } else enabled.add(key);
      btn.setAttribute("aria-pressed", String(enabled.has(key)));
      draw();
    };
    legend.append(btn);
  }
  const graph = el("div", null, "usage-graph"),
    dates = el("div", null, "usage-x");
  dates.append(
    el("span", dateLabel(first, data.step)),
    el("span", dateLabel(last, data.step)),
  );
  graph.append(yAxis, plot, dates);
  section.append(legend, graph, detail);
  draw();
  return section;
}
export function renderAnalytics(data, grouping, workspaces, table) {
  const box = el("div", null, "usage-analytics"),
    summary = el("div", null, "usage-metrics"),
    t = data.totals;
  const total =
    t.input_tokens == null && t.output_tokens == null
      ? null
      : (t.input_tokens ?? 0) + (t.output_tokens ?? 0);
  function composition(label, headline, parts, denominator) {
    const block = el("section", null, "usage-composition"),
      bar = el("div", null, "usage-proportions"),
      legend = el("div", null, "usage-parts");
    block.append(el("h3", label), el("strong", count(headline)));
    for (const [name, value, color] of parts) {
      const part = el("span"),
        entry = el("span", name + " " + count(value));
      entry.style.setProperty("--series", color);
      if (value != null && denominator > 0) {
        part.style.width = (100 * value) / denominator + "%";
        part.style.background = color;
        bar.append(part);
      }
      legend.append(entry);
    }
    bar.setAttribute("aria-hidden", "true");
    block.append(bar, legend);
    summary.append(block);
  }
  composition(
    "Token 用量",
    t.requests ? total : 0,
    [
      ["输入", t.requests ? t.input_tokens : 0, tokenMetrics[0][2]],
      ["输出", t.requests ? t.output_tokens : 0, tokenMetrics[1][2]],
    ],
    total,
  );
  composition(
    "推理请求",
    t.requests,
    [
      ["成功", t.successes, "#318679"],
      ["失败", t.requests - t.successes, "#ba644f"],
    ],
    t.requests,
  );
  if (!t.requests) {
    box.append(trend(data, tokenMetrics, "请求趋势"));
    return box;
  }
  box.append(summary);
  if (t.complete < t.requests)
    box.append(
      el(
        "p",
        total == null
          ? `共 ${count(t.requests)} 次请求，暂无用量数据。`
          : `有 ${count(t.requests - t.complete)} 次请求的用量不完整，实际用量可能更高。`,
        "usage-coverage",
      ),
    );
  const modes = [
    ["Token 趋势", tokenMetrics, 0],
    [
      "网关吞吐",
      [
        ["input_rate", "输入 Token/s", "#326ecc"],
        ["output_rate", "输出 Token/s", "#098079"],
      ],
      0,
    ],
    ["请求速率", [["rpm", "请求/分钟", "#326ecc"]], 0],
    [
      "首 Token 延迟",
      [
        ["ttft_p50_ms", "P50 · ms", "#098079"],
        ["ttft_p95_ms", "P95 · ms", "#a3722d"],
      ],
      null,
    ],
    [
      "请求总耗时",
      [
        ["p50_ms", "P50 · ms", "#098079"],
        ["p95_ms", "P95 · ms", "#a3722d"],
      ],
      null,
    ],
  ];
  const mode = el("select"),
    area = el("div");
  mode.setAttribute("aria-label", "趋势指标");
  for (const [i, [name]] of modes.entries()) mode.add(new Option(name, i));
  function switchTrend() {
    const [name, metrics, gap] = modes[Number(mode.value)];
    const panel = trend(data, metrics, name, gap, metrics === tokenMetrics);
    panel.querySelector("h3").textContent = "请求趋势";
    panel.querySelector("header").append(mode);
    area.replaceChildren(panel);
  }
  mode.onchange = switchTrend;
  switchTrend();
  const performanceRow = el("div", null, "usage-performance-row");
  performanceRow.append(area, performanceSummary(t, { compact: true }));
  box.append(performanceRow);
  const diagnosis = el("details", null, "usage-diagnostics"),
    body = el("div");
  diagnosis.append(el("summary", "输入长度与失败原因"), body);
  if (data.lengths.length)
    body.append(
      table(
        [
          "输入长度（Token）",
          "成功请求",
          "首 Token 样本",
          "首 Token P50",
          "首 Token P95",
        ],
        data.lengths.map((r) => [
          {
            "-1": "暂无数据",
            0: "0–1,023",
            1: "1,024–8,191",
            2: "8,192–32,767",
            3: "32,768 及以上",
          }[r.segment],
          r.samples,
          r.ttft_samples,
          measurement(r.ttft_p50_ms, "ms"),
          measurement(r.ttft_p95_ms, "ms"),
        ]),
      ),
    );
  const categories = {
    rate_limit: "限流",
    cancelled: "客户端中断",
    timeout: "超时",
    upstream: "上游错误",
    service: "服务不可用或内部错误",
    client: "请求或凭据错误",
  };
  if (data.errors.length)
    body.append(
      table(
        ["失败原因", "请求数"],
        data.errors.map((r) => [categories[r.category], r.requests]),
      ),
    );
  else body.append(el("p", "此范围内没有失败请求。"));

  const section = el("section", null, "usage-breakdown"),
    h = el("header");
  h.append(el("h3", "用量明细"), grouping);
  section.append(h);
  const label = grouping.selectedOptions[0].textContent;
  const columns = [label, "推理请求", "输入 Token", "输出 Token"];
  if (t.cached_tokens != null) columns.push("其中缓存命中");
  columns.push("首 Token P95", "总耗时 P95", "生成速度");
  if (data.groups.length) {
    section.append(
      table(
        columns,
        data.groups.map((r) => {
          let name = r.label ?? "未识别";
          if (grouping.value === "workspace")
            name = workspaces[r.group_id]?.name || name;
          if (grouping.value === "key" && r.group_id)
            name += " · " + r.group_id.slice(-8);
          const values = [
            name,
            count(r.requests),
            count(r.input_tokens),
            count(r.output_tokens),
          ];
          if (t.cached_tokens != null) values.push(count(r.cached_tokens));
          values.push(
            measurement(r.ttft_p95_ms, "ms"),
            measurement(r.p95_ms, "ms"),
            measurement(r.generation_tps, "Token/s"),
          );
          return values;
        }),
      ),
    );
  } else section.append(el("p", "暂无用量记录", "usage-empty"));
  box.append(section, diagnosis);
  return box;
}
