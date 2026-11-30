const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const sources = {
  calls: "最近 API 调用",
  model: "模型日志",
  gateway: "网关运行日志",
};

function levelOf(line) {
  // Read an explicit log level from the prefix, leaving unknown formats unclassified.
  const prefix = line.slice(0, 150).replace(/\x1b\[[0-9;]*m/g, "");
  const token = prefix
    .match(
      /(?:^|\s|\[)(error|fatal|critical|crit|alert|emerg|warn(?:ing)?|info|debug|notice)(?=\]|:|\s|$)/i,
    )?.[1]
    ?.toUpperCase();
  if (/^(ERROR|FATAL|CRIT|ALERT|EMERG)/.test(token)) return "error";
  return token?.startsWith("WARN") ? "warn" : "normal";
}

const milliseconds = (n) =>
  n == null || !Number.isFinite(n)
    ? "—"
    : n >= 1000
      ? (n / 1000).toFixed(2) + " s"
      : Math.round(n) + " ms";

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * q) - 1),
  );
  return sorted[idx];
}

function appendHighlighted(container, text, query) {
  if (!query) {
    container.textContent = text;
    return;
  }
  const lower = text.toLowerCase();
  let start = 0,
    pos = lower.indexOf(query, start);
  if (pos === -1) {
    container.textContent = text;
    return;
  }
  while (pos !== -1) {
    if (pos > start) container.append(text.slice(start, pos));
    container.append(el("mark", text.slice(pos, pos + query.length), "log-hit"));
    start = pos + query.length;
    pos = lower.indexOf(query, start);
  }
  if (start < text.length) container.append(text.slice(start));
}

async function copyText(text, button, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
    button.dataset.copied = "true";
    button.textContent = "已复制";
    setTimeout(() => {
      if (button.isConnected) {
        delete button.dataset.copied;
        button.textContent = defaultLabel;
      }
    }, 1800);
  } catch {
    button.textContent = "复制失败";
    setTimeout(() => {
      if (button.isConnected) button.textContent = defaultLabel;
    }, 1800);
  }
}

export function createLogs({
  api,
  showView,
  isActive,
  getCatalog,
  fillObjectSelect,
  formatTime,
  openJob,
}) {
  let source = "calls",
    version = 0,
    pending = null,
    records = [],
    level = "all",
    empty = null;
  let updated = "",
    highlighted = null,
    missingObject = false;
  const requestView = () => source === "calls";
  const belongs = (status, id) => status.composition?.id === id;

  function configure(key, requestedId) {
    version++;
    source = Object.hasOwn(sources, key) ? key : "calls";
    records = [];
    level = "all";
    empty = null;
    updated = "";
    highlighted = null;
    $("logs-view").dataset.source = source;
    $("log-title").textContent = sources[source];
    $("log-context").textContent =
      {
        calls: "近 7 天，最多 100 条",
        gateway: "服务器共用网关",
      }[source] || "";
    for (const tab of document.querySelectorAll(".log-tabs a")) {
      if (tab.dataset.source === source)
        tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    const kind = source === "model" ? "deployments" : "workspaces";
    const options = Object.entries(getCatalog(kind)).map(([id, r]) => [
      id,
      r.name,
    ]);
    if (source === "calls") options.unshift(["", "全部项目"]);
    const select = $("log-object");
    fillObjectSelect(select, options);
    missingObject = Boolean(
      requestedId && !options.some(([id]) => id === requestedId),
    );
    if (requestedId || source === "calls") select.value = requestedId || "";
    $("log-object-label").hidden = !requestView() && source !== "model";
    $("log-object-name").textContent =
      source === "model" ? "部署实例" : "API 项目";
    $("log-search").value = "";
    $("log-search").placeholder = requestView()
      ? "搜索请求 ID、接口或状态码 (按 / 聚焦)"
      : "搜索日志关键词 (按 / 聚焦)";
    const wrapLabel = $("log-wrap-label");
    if (wrapLabel) wrapLabel.hidden = requestView();
    $("log-options").open = false;
    $("log-status").textContent = "正在读取…";
    render();
  }

  async function modelData(id) {
    const before = await api("/status", { dedupe: false });
    if (!belongs(before, id)) {
      const recent = await api("/jobs").catch(() => []);
      const job = recent.find(
        (j) =>
          j.composition?.kind === "deployments" &&
          j.composition.id === id &&
          ["start", "restore", "redeploy"].includes(j.action),
      );
      const external = getCatalog("deployments")[id]?.data.mode === "external";
      return {
        empty: {
          title: external
            ? "模型日志由外部服务管理"
            : before.state === "unknown"
              ? "当前无法确认实例状态"
              : "此部署没有运行中的实例",
          job,
        },
      };
    }
    const text = (await api("/logs", { dedupe: false })).text;
    const after = await api("/status", { dedupe: false });
    if (!belongs(after, id) || before.job !== after.job)
      return { empty: { title: "实例已切换，请刷新日志" } };
    return { text };
  }

  async function load(id) {
    if (missingObject) {
      return {
        empty: {
          title: source === "model" ? "找不到此部署实例" : "找不到此 API 项目",
        },
      };
    }
    if (source === "calls") {
      const query = new URLSearchParams({ requests_only: "true" });
      if (id) query.set("workspace", id);
      const body = await api("/usage?" + query);
      return { rows: body.requests };
    }
    if (source === "model") {
      if (!id) return { empty: { title: "没有可查看的部署实例" } };
      return modelData(id);
    }
    return api("/services/gateway/logs");
  }

  async function refresh() {
    if (!isActive() || pending === version) return;
    const ticket = version;
    pending = ticket;
    $("log-refresh").disabled = true;
    if (!records.length) $("log-status").textContent = "正在读取…";
    try {
      const data = await load($("log-object").value);
      if (!isActive() || version !== ticket) return;
      if (data.source === "native_gateway") {
        $("log-context").textContent = "Nginx 错误日志";
      }
      empty = data.empty;
      if (data.rows) {
        records = data.rows.map((row) => {
          const code = Number(row.status);
          const ms = row.duration_ms;
          const project =
            getCatalog("workspaces")[row.workspace || row.workspace_id]?.name;
          return {
            raw: row,
            code,
            ms,
            project,
            level: code >= 400 ? "error" : "normal",
            searchable: [
              row.id,
              row.request_id,
              project,
              row.member_name,
              row.model,
              row.reason,
              row.route,
              code,
              row.time,
              formatTime(row.time),
            ]
              .join(" ")
              .toLowerCase(),
          };
        });
      } else {
        records = (data.text || "")
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => ({
            raw: line,
            level: levelOf(line),
            searchable: line.toLowerCase(),
          }));
      }
      updated =
        "更新于 " + new Date().toLocaleTimeString("zh-CN", { hour12: false });
    } catch (e) {
      if (!isActive() || version !== ticket) return;
      records = [];
      empty = { title: "无法读取" + sources[source], detail: e.message };
      updated = "";
    } finally {
      if (pending === ticket) pending = null;
      if (isActive() && version === ticket) {
        $("log-refresh").disabled = false;
        $("log-status").textContent = updated;
        render();
      }
    }
  }

  const matching = () =>
    records.filter((r) =>
      r.searchable.includes($("log-search").value.trim().toLowerCase()),
    );
  const visible = (list) =>
    list.filter((r) => level === "all" || r.level === level);

  function filters(matches) {
    const controls = $("log-levels");
    const levels = requestView()
      ? [
          ["all", "全部"],
          ["error", "失败"],
        ]
      : [
          ["all", "全部"],
          ["error", "错误"],
          ["warn", "警告"],
        ];
    // Keep the focused control in place while polling.
    for (const [key, label] of levels) {
      let b = controls.querySelector("[data-level=" + key + "]");
      if (!b) {
        b = el("button");
        b.type = "button";
        b.dataset.level = key;
        b.onclick = () => {
          level = key;
          render();
        };
        controls.append(b);
      }
      b.textContent =
        label +
        " " +
        (key === "all"
          ? matches.length
          : matches.filter((r) => r.level === key).length);
      b.setAttribute("aria-pressed", String(level === key));
    }
    if (requestView()) controls.querySelector("[data-level=warn]")?.remove();
  }

  function showChartReadout(record) {
    const readout = $("log-chart-readout");
    if (!readout) return;
    if (!record) {
      readout.textContent = "悬停或点击柱条定位对应请求";
      return;
    }
    readout.replaceChildren(
      el("strong", milliseconds(record.ms)),
      " · HTTP " +
        record.code +
        " · " +
        (record.raw.route || "—") +
        " · " +
        formatTime(record.raw.time),
    );
  }

  function drawChart(items, rows) {
    const figure = $("log-chart"),
      bars = $("log-bars");
    const timed = items
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => Number.isFinite(r.ms) && r.ms >= 0);
    figure.hidden = !requestView() || !timed.length;
    bars.replaceChildren();
    if (figure.hidden) return;
    const durations = timed.map(({ r }) => r.ms).sort((a, b) => a - b);
    const peak = durations.at(-1);
    const p50 = quantile(durations, 0.5);
    const p95 = quantile(durations, 0.95);
    const chart = el("div", null, "log-chart-track");
    const chronological = timed.slice().reverse();

    const selectBar = (index, focus) => {
      const { r, i } = chronological[index];
      chart.querySelector("[aria-current]")?.removeAttribute("aria-current");
      const bar = chart.children[index];
      bar.setAttribute("aria-current", "true");
      const previous = chart.querySelector('[tabindex="0"]');
      if (previous) previous.tabIndex = -1;
      bar.tabIndex = 0;
      if (focus) bar.focus();
      highlighted = r.raw.id || r.raw.request_id;
      rows.forEach((row, j) => {
        row.classList.toggle("log-selected", i === j);
        row
          .querySelector(".request-route")
          .setAttribute("aria-expanded", String(i === j));
      });
      inspectRequest(r);
      showChartReadout(r);
      (window.matchMedia("(max-width:950px)").matches
        ? $("request-inspector")
        : rows[i]
      ).scrollIntoView({ block: "nearest" });
    };

    chronological.forEach(({ r }, index) => {
      const b = el("button", null, r.level === "error" ? "is-error" : "");
      b.type = "button";
      b.tabIndex = index === chronological.length - 1 ? 0 : -1;
      if (rId(r) === highlighted) b.setAttribute("aria-current", "true");
      const title =
        formatTime(r.raw.time) +
        " · HTTP " +
        r.code +
        " · " +
        milliseconds(r.ms);
      b.title = title;
      b.setAttribute("aria-label", title);
      const bar = el("span");
      bar.style.height = Math.max(4, (100 * r.ms) / Math.max(1, peak)) + "%";
      b.append(bar);
      b.onpointerenter = () => showChartReadout(r);
      b.onfocus = () => showChartReadout(r);
      b.onclick = () => selectBar(index, false);
      b.onkeydown = (e) => {
        if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? timed.length - 1
                : index + (e.key === "ArrowLeft" ? -1 : 1);
          selectBar(Math.max(0, Math.min(timed.length - 1, next)), true);
        }
      };
      chart.append(b);
    });
    chart.onpointerleave = () => {
      const selected = items.find((r) => rId(r) === highlighted);
      showChartReadout(selected || null);
    };

    const meta = $("log-chart-meta");
    if (meta) {
      meta.replaceChildren(
        el("span", "P50 " + milliseconds(p50)),
        el("span", "P95 " + milliseconds(p95)),
      );
      const peakSpan = el("span", "峰值 " + milliseconds(peak));
      peakSpan.id = "log-peak";
      meta.append(peakSpan);
    } else {
      $("log-peak").textContent = "峰值 " + milliseconds(peak);
    }
    bars.append(chart);
    showChartReadout(items.find((r) => rId(r) === highlighted) || null);
  }

  const rId = (record) => record.raw.id || record.raw.request_id;
  function inspectRequest(record) {
    const box = $("request-inspector");
    box.hidden = !record;
    if (!record) return;
    const v = record.raw,
      id = rId(record),
      fields = el("dl");
    for (const [label, value] of [
      ["请求 ID", id],
      ["接口", v.route],
      ["状态码", Number.isFinite(record.code) ? "HTTP " + record.code : ""],
      ["耗时", milliseconds(record.ms)],
      ["项目", record.project],
      ["调用成员", v.member_name],
      ["密钥", v.key_name],
      ["模型", v.model],
      ["失败原因", v.reason],
    ]) {
      if (value != null && value !== "")
        fields.append(el("dt", label), el("dd", value));
    }
    const nodes = [fields];
    if (id) {
      const copyBtn = el("button", "复制请求 ID", "quiet copy-btn");
      copyBtn.type = "button";
      copyBtn.onclick = () => copyText(String(id), copyBtn, "复制请求 ID");
      nodes.push(copyBtn);
    }
    $("request-fields").replaceChildren(...nodes);
  }

  function requestTable(items) {
    const table = el("table", null, "log-table");
    const header = table.createTHead().insertRow();
    for (const label of ["状态", "接口", "时间", "耗时"])
      header.append(el("th", label));
    const body = table.createTBody(),
      rows = [];
    for (const r of items) {
      const tr = body.insertRow(),
        id = rId(r);
      rows.push(tr);
      const selected = Boolean(id && id === highlighted);
      tr.classList.toggle("log-selected", selected);
      tr.insertCell().append(
        el(
          "span",
          String(r.code),
          "log-badge " + (r.level === "error" ? "failed" : "ok"),
        ),
      );
      const route = el("button", r.raw.route, "request-route");
      route.type = "button";
      route.setAttribute("aria-expanded", String(selected));
      route.setAttribute("aria-controls", "request-inspector");
      route.onclick = () => {
        highlighted = highlighted === id ? null : id;
        requestTable(items);
        $("log-rows")
          .querySelectorAll(".request-route")
          [rows.indexOf(tr)]?.focus({ preventScroll: true });
        if (highlighted && window.matchMedia("(max-width:950px)").matches)
          $("request-inspector").scrollIntoView({ block: "nearest" });
      };
      tr.insertCell().append(route);
      tr.insertCell().textContent = formatTime(r.raw.time);
      tr.insertCell().textContent = milliseconds(r.ms);
    }
    $("log-rows").replaceChildren(table);
    inspectRequest(items.find((r) => rId(r) === highlighted));
    drawChart(items, rows);
  }

  $("request-close").onclick = () => {
    const index =
      Array.from($("log-rows").querySelectorAll("tr")).findIndex((tr) =>
        tr.classList.contains("log-selected"),
      ) - 1;
    highlighted = null;
    render();
    $("log-rows")
      .querySelectorAll(".request-route")
      [index]?.focus({ preventScroll: true });
  };

  function render() {
    const matches = matching(),
      items = visible(matches),
      requests = requestView(),
      query = $("log-search").value.trim().toLowerCase();
    $("log-download").disabled = !items.length;
    if ($("log-copy")) $("log-copy").disabled = !items.length;
    $("log-output").hidden = requests || !items.length;
    $("log-rows").hidden = !requests || !items.length;
    $("log-empty").hidden = Boolean(items.length) || (!empty && !updated);
    $("log-levels").hidden = !records.length;
    $("log-search").parentElement.hidden = !records.length;
    $("log-status").parentElement.hidden =
      !records.length && Boolean(empty || updated);
    filters(matches);
    inspectRequest(null);
    $("log-output").replaceChildren();
    $("log-rows").replaceChildren();
    $("log-chart").hidden = true;
    if (!items.length) {
      const box = $("log-empty");
      box.replaceChildren(
        el(
          "h3",
          empty?.title || (records.length ? "没有匹配的记录" : "暂无记录"),
        ),
      );
      if (empty?.detail) box.append(el("p", empty.detail));
      if (empty?.job) {
        const job = empty.job,
          b = el("button", "查看最近启动任务", "quiet");
        b.type = "button";
        b.onclick = () => openJob(job);
        box.append(b);
      }
    } else if (requests) {
      requestTable(items);
    } else {
      const fragment = document.createDocumentFragment();
      for (const r of items) {
        const line = el("div", null, "log-line " + r.level);
        const content = el("span");
        appendHighlighted(content, r.raw, query);
        line.append(content);
        fragment.append(line);
      }
      $("log-output").append(fragment);
    }
  }

  $("log-object").onchange = () =>
    showView(
      "logs/" +
        source +
        ($("log-object").value
          ? "/" + encodeURIComponent($("log-object").value)
          : ""),
    );
  $("log-refresh").onclick = refresh;
  $("log-auto").onchange = () => {
    if ($("log-auto").checked) refresh();
  };
  if ($("log-wrap")) {
    $("log-wrap").onchange = () => {
      $("log-output").classList.toggle("is-nowrap", !$("log-wrap").checked);
    };
  }
  $("log-search").oninput = render;
  if ($("log-copy")) {
    $("log-copy").onclick = () => {
      const data = visible(matching()).map((r) => r.raw);
      if (!data.length) return;
      const text = requestView()
        ? JSON.stringify(data, null, 2)
        : data.join("\n");
      copyText(text, $("log-copy"), "复制筛选结果");
    };
  }
  $("log-download").onclick = () => {
    const data = visible(matching()).map((r) => r.raw);
    if (!data.length) return;
    const json = requestView(),
      url = URL.createObjectURL(
        new Blob([json ? JSON.stringify(data, null, 2) : data.join("\n")], {
          type: json ? "application/json" : "text/plain",
        }),
      );
    const a = el("a");
    a.href = url;
    a.download = "phyxi-" + source + (json ? ".json" : ".log");
    a.click();
    URL.revokeObjectURL(url);
    $("log-options").open = false;
  };
  return { configure, refresh };
}
