import { performanceSummary, measurement } from "./performance.js";

// Token counts come directly from upstream usage. A missing counter is distinct from zero.
const tokenMetrics = [
  ["input_tokens", "输入 Token", "#326ecc"],
  ["output_tokens", "输出 Token", "#098079"],
  ["cached_tokens", "其中缓存命中", "#a3722d"],
];
const format = new Intl.NumberFormat("zh-CN");
const collator = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});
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

function reorderRows(tbody, orderedRows) {
  for (const row of orderedRows) {
    if (typeof tbody.moveBefore === "function") tbody.moveBefore(row, null);
    else tbody.append(row);
  }
}

function buildSortableTable(id, captionText, columns, rows) {
  const wrapper = el("div", null, "table-scroll");
  wrapper.tabIndex = 0;
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", captionText);

  const table = el("table", null, "parameter-table sortable-table");
  table.id = id;
  const caption = el("caption", captionText, "sr-only");
  table.append(caption);

  const thead = table.createTHead();
  const headRow = thead.insertRow();
  columns.forEach(({ label, type }) => {
    const th = document.createElement("th");
    th.scope = "col";
    th.dataset.type = type;
    const btn = el("button", label, "sort-btn");
    btn.type = "button";
    btn.setAttribute("commandfor", id);
    btn.setAttribute("command", "--sort");
    th.append(btn);
    headRow.append(th);
  });

  const tbody = table.createTBody();
  for (const cells of rows) {
    const tr = tbody.insertRow();
    for (const cell of cells) {
      const td = tr.insertCell();
      td.textContent = cell.text;
      if (cell.raw != null) td.dataset.value = String(cell.raw);
    }
  }

  const status = el("div", "", "table-sort-status");
  status.setAttribute("role", "status");

  function sortBy(button) {
    const th = button.closest("th");
    if (!th) return;
    const direction =
      th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
    for (const header of thead.rows[0].cells)
      header.removeAttribute("aria-sort");
    th.setAttribute("aria-sort", direction);

    const colIndex = th.cellIndex;
    const type = th.dataset.type;
    const factor = direction === "ascending" ? 1 : -1;
    const keyed = [...tbody.rows].map((row) => {
      const td = row.cells[colIndex];
      const hasRaw = td.dataset.value !== undefined;
      const val =
        type === "number"
          ? hasRaw
            ? Number(td.dataset.value)
            : null
          : td.textContent.trim();
      return { row, val };
    });
    keyed.sort((a, b) => {
      if (type === "number") {
        const aMissing = a.val == null || Number.isNaN(a.val);
        const bMissing = b.val == null || Number.isNaN(b.val);
        if (aMissing && bMissing) return 0;
        if (aMissing) return 1;
        if (bMissing) return -1;
        return factor * (a.val - b.val);
      }
      return factor * collator.compare(a.val, b.val);
    });
    const ordered = keyed.map((entry) => entry.row);
    if (typeof table.startViewTransition === "function") {
      table.startViewTransition(() => reorderRows(tbody, ordered));
    } else {
      reorderRows(tbody, ordered);
    }
    status.textContent = `已按${button.textContent.trim()}${direction === "ascending" ? "升序" : "降序"}排列，共 ${ordered.length} 行`;
  }

  table.addEventListener("command", (event) => {
    if (event.command === "--sort" && event.source) sortBy(event.source);
  });
  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    for (const button of thead.querySelectorAll('button[command="--sort"]')) {
      button.addEventListener("click", () => sortBy(button));
    }
  }

  wrapper.append(table, status);
  return wrapper;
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
  const cursor = el("i", null, "usage-cursor");
  const dotsLayer = el("div");
  dotsLayer.setAttribute("aria-hidden", "true");
  const tooltip = el("div", null, "chart-tooltip");
  tooltip.hidden = true;
  tooltip.setAttribute("aria-hidden", "true");
  plot.append(svg, cursor, dotsLayer, tooltip);

  const detail = el("output", null, "usage-values");
  const value = (t, key) => (rows.has(t) ? rows.get(t)[key] : missing);
  function fraction(index) {
    if (columns) return (index + 0.5) / buckets.length;
    return buckets.length === 1 ? 0.5 : index / (buckets.length - 1);
  }
  let position = buckets.length - 1,
    currentCeiling = 4,
    pointerInside = false;

  function renderReadout(index) {
    const t = buckets[index];
    const stamp = dateLabel(t, data.step);
    const activeSeries = metrics.filter(([key]) => enabled.has(key));
    const plainText = [
      stamp,
      ...activeSeries.map(([key, label]) => label + " " + count(value(t, key))),
    ].join("　");

    detail.replaceChildren();
    detail.append(el("span", stamp, "usage-values-time"));
    for (const [key, label, color] of activeSeries) {
      const item = el("span", null, "usage-values-item");
      const dot = el("span", null, "usage-values-dot");
      dot.style.background = color;
      item.append(dot, label + " ", el("strong", count(value(t, key))));
      detail.append(item);
    }
    plot.setAttribute("aria-valuenow", index);
    plot.setAttribute("aria-valuetext", plainText);

    dotsLayer.replaceChildren();
    if (!columns) {
      const leftPct = (100 * fraction(index)).toFixed(2) + "%";
      for (const [key, , color] of activeSeries) {
        const v = value(t, key);
        if (v == null) continue;
        const dot = el("span", null, "usage-active-dot");
        dot.style.left = leftPct;
        dot.style.top = (((178 - (176 * v) / currentCeiling) / 180) * 100).toFixed(2) + "%";
        dot.style.background = color;
        dot.style.boxShadow = `0 0 0 1.5px ${color}`;
        dotsLayer.append(dot);
      }
    }

    if (pointerInside) {
      tooltip.replaceChildren();
      tooltip.append(el("span", stamp, "chart-tooltip-time"));
      for (const [key, label, color] of activeSeries) {
        const row = el("div", null, "chart-tooltip-row");
        const left = el("span", null, "chart-tooltip-label");
        const sw = el("span", null, "chart-tooltip-swatch");
        sw.style.background = color;
        left.append(sw, label);
        row.append(left, el("span", count(value(t, key)), "chart-tooltip-value"));
        tooltip.append(row);
      }
      tooltip.hidden = false;
      const plotW = plot.clientWidth || 400;
      const tipW = tooltip.offsetWidth || 168;
      const xPx = fraction(index) * plotW;
      let left = xPx + 12;
      if (left + tipW > plotW - 6) left = xPx - tipW - 12;
      left = Math.max(6, Math.min(plotW - tipW - 6, left));
      tooltip.style.left = left + "px";
    } else {
      tooltip.hidden = true;
    }
  }

  function inspect(index) {
    position = Math.max(0, Math.min(buckets.length - 1, index));
    cursor.style.left = 100 * fraction(position) + "%";
    renderReadout(position);
  }

  plot.tabIndex = 0;
  plot.setAttribute("role", "slider");
  plot.setAttribute("aria-label", "按时间查看" + title);
  plot.setAttribute("aria-valuemin", 0);
  plot.setAttribute("aria-valuemax", buckets.length - 1);
  plot.onpointermove = (e) => {
    pointerInside = true;
    const bounds = plot.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - bounds.left) / bounds.width));
    inspect(
      columns
        ? Math.floor(ratio * buckets.length)
        : Math.round(ratio * (buckets.length - 1)),
    );
  };
  plot.onpointerleave = () => {
    pointerInside = false;
    tooltip.hidden = true;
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
    currentCeiling = ceiling;
    for (let i = 4; i >= 0; i--)
      yAxis.append(el("span", format.format((ceiling * i) / 4)));
    const visible = metrics.filter(([key]) => enabled.has(key));
    const groupWidth = Math.min((1000 / buckets.length) * 0.78, 80);
    const barWidth = groupWidth / visible.length;
    for (const [series, [key, , color]] of visible.entries()) {
      let path = "",
        area = "",
        segment = "",
        startX = 0,
        endX = 0,
        previous = false;
      const closeArea = () => {
        if (segment) area += segment + `L${endX} 178L${startX} 178Z `;
        segment = "";
      };
      for (const [i, t] of buckets.entries()) {
        const v = value(t, key);
        if (v == null) {
          closeArea();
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
        if (!previous) startX = x;
        endX = x;
        const cmd = (previous ? "L" : "M") + x + " " + y + " ";
        path += cmd;
        segment += cmd;
        previous = true;
      }
      if (!columns) closeArea();
      if (!columns && area) {
        const fill = document.createElementNS(ns, "path");
        fill.setAttribute("d", area);
        fill.setAttribute("fill", color);
        fill.setAttribute("opacity", "0.08");
        svg.append(fill);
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
  if (t.complete < t.requests) {
    box.append(
      el(
        "p",
        total == null
          ? `共 ${count(t.requests)} 次请求，暂无用量数据。`
          : `有 ${count(t.requests - t.complete)} 次请求的用量不完整，实际用量可能更高。`,
        "usage-coverage",
      ),
    );
  }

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
    body = el("div", null, "usage-diag-grid");
  diagnosis.append(el("summary", "输入长度与失败原因"), body);

  const lengthPanel = el("section", null, "usage-diag-panel");
  lengthPanel.append(el("h4", "输入长度分布"));
  if (data.lengths.length) {
    const lengthTbl = table(
      [
        "输入长度（Token）",
        "成功请求",
        "首 Token 样本",
        "首 Token P50",
        "首 Token P95",
      ],
      data.lengths.map((r) => [
        {
          "-1": "—",
          0: "0–1,023",
          1: "1,024–8,191",
          2: "8,192–32,767",
          3: "32,768+",
        }[r.segment],
        count(r.samples),
        count(r.ttft_samples),
        measurement(r.ttft_p50_ms, "ms"),
        measurement(r.ttft_p95_ms, "ms"),
      ]),
      { numericCols: [1, 2, 3, 4] },
    );
    lengthPanel.append(lengthTbl);
  } else {
    lengthPanel.append(el("p", "暂无分段统计。", "usage-empty-inline"));
  }
  body.append(lengthPanel);

  const errorPanel = el("section", null, "usage-diag-panel");
  errorPanel.append(el("h4", "失败原因分布"));
  const categories = {
    rate_limit: "限流",
    cancelled: "客户端中断",
    timeout: "超时",
    upstream: "上游错误",
    service: "服务不可用或内部错误",
    client: "请求或凭据错误",
  };
  if (data.errors.length) {
    const errList = el("ul", null, "usage-error-list");
    const totalErrors = data.errors.reduce((sum, r) => sum + (r.requests || 0), 0) || 1;
    for (const r of data.errors) {
      const li = el("li");
      const label = el("span", categories[r.category] || r.category, "usage-error-name");
      const pct = Math.round((r.requests / totalErrors) * 100);
      const barWrap = el("span", null, "usage-error-bar");
      const barFill = el("span");
      barFill.style.width = Math.max(6, pct) + "%";
      barWrap.append(barFill);
      const badge = el("strong", count(r.requests) + " 次", "usage-error-count");
      li.append(label, barWrap, badge);
      errList.append(li);
    }
    errorPanel.append(errList);
  } else {
    errorPanel.append(el("p", "此范围内没有失败请求。", "usage-empty-inline"));
  }
  body.append(errorPanel);

  const section = el("section", null, "usage-breakdown"),
    h = el("header");
  h.append(el("h3", "用量明细"), grouping);
  section.append(h);
  const label = grouping.selectedOptions[0].textContent;
  const colDefs = [
    { label, type: "text" },
    { label: "推理请求", type: "number" },
    { label: "输入 Token", type: "number" },
    { label: "输出 Token", type: "number" },
  ];
  if (t.cached_tokens != null)
    colDefs.push({ label: "其中缓存命中", type: "number" });
  colDefs.push(
    { label: "首 Token P95", type: "number" },
    { label: "总耗时 P95", type: "number" },
    { label: "生成速度", type: "number" },
  );

  if (data.groups.length) {
    const tableRows = data.groups.map((r) => {
      let name = r.label ?? "未识别";
      if (grouping.value === "workspace")
        name = workspaces[r.group_id]?.name || name;
      if (grouping.value === "key" && r.group_id)
        name += " · " + r.group_id.slice(-8);
      const cells = [
        { text: name },
        { text: count(r.requests), raw: r.requests },
        { text: count(r.input_tokens), raw: r.input_tokens },
        { text: count(r.output_tokens), raw: r.output_tokens },
      ];
      if (t.cached_tokens != null)
        cells.push({ text: count(r.cached_tokens), raw: r.cached_tokens });
      cells.push(
        { text: measurement(r.ttft_p95_ms, "ms"), raw: r.ttft_p95_ms },
        { text: measurement(r.p95_ms, "ms"), raw: r.p95_ms },
        { text: measurement(r.generation_tps, "Token/s"), raw: r.generation_tps },
      );
      return cells;
    });
    section.append(
      buildSortableTable("usage-breakdown-table", "用量明细", colDefs, tableRows),
    );
  } else {
    section.append(el("p", "暂无用量记录", "usage-empty"));
  }
  box.append(section, diagnosis);
  return box;
}
