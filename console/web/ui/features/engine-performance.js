import { measurement } from "./performance.js";

function format(value, unit) {
  if (value > 0 && value < 0.1)
    return Number(value.toPrecision(2)) + " " + unit;
  return measurement(value, unit);
}

const clock = (t) =>
  new Date(t * 1000).toLocaleTimeString("zh-CN", { hour12: false });
const el = (tag, text) =>
  Object.assign(document.createElement(tag), { textContent: text ?? "" });
const groups = [
  [
    "负载与吞吐",
    [
      ["output_tps", "输出吞吐", "Token/s"],
      ["input_tps", "输入吞吐", "Token/s"],
      ["prefill_active_tps", "预填充处理速度", "Token/s"],
      ["decode_active_tps", "解码处理速度", "Token/s"],
      ["running", "运行中请求", "个"],
      ["waiting", "等待请求", "个"],
      ["requests_per_second", "完成请求", "req/s"],
    ],
  ],
  [
    "请求延迟 · P95",
    [
      ["ttft_p95_ms", "首 Token", "ms"],
      ["itl_p95_ms", "Token 间隔", "ms"],
      ["e2e_p95_ms", "端到端", "ms"],
      ["queue_p95_ms", "排队", "ms"],
      ["prefill_p95_ms", "预填充", "ms"],
      ["decode_p95_ms", "解码", "ms"],
    ],
  ],
  [
    "缓存与调度",
    [
      ["kv_percent", "KV 缓存最高占用", "%"],
      ["prefix_hit_percent", "前缀缓存命中率", "%"],
      ["preemptions", "区间抢占", "次"],
      ["cached_tps", "复用缓存吞吐", "Token/s"],
      ["spec_accept_percent", "推测解码接受率", "%"],
    ],
  ],
];
function svgElement(tag, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, value);
  return node;
}
function trend(samples, metric) {
  const first = samples[0].unix,
    last = samples.at(-1).unix;
  const x = (t) =>
    last === first ? 500 : 4 + (992 * (t - first)) / (last - first);
  const peak = Math.max(...samples.map((row) => metric.read(row) ?? 0));
  const ceiling = metric.unit === "%" ? Math.max(100, peak) : peak || 1;
  const y = (v) => 122 - (112 * v) / ceiling;
  const svg = svgElement("svg", {
    viewBox: "0 0 1000 128",
    preserveAspectRatio: "none",
    "aria-hidden": "true",
  });
  for (const axis of [10, 66, 122])
    svg.append(
      svgElement("line", {
        x1: 0,
        x2: 1000,
        y1: axis,
        y2: axis,
        class: "engine-gridline",
      }),
    );
  let path = "",
    area = "",
    segment = "",
    startX,
    endX,
    previous;
  function closeArea() {
    if (segment) area += segment + "L" + endX + " 122 L" + startX + " 122 Z ";
    segment = "";
  }
  for (const row of samples) {
    const value = metric.read(row);
    if (value == null) {
      previous = null;
      continue;
    }
    const start =
      !previous ||
      row.owner !== previous.owner ||
      row.unix - previous.unix > 45;
    if (start) {
      closeArea();
      startX = x(row.unix).toFixed(2);
    }
    endX = x(row.unix).toFixed(2);
    const point =
      (start ? "M" : "L") +
      x(row.unix).toFixed(2) +
      " " +
      y(value).toFixed(2) +
      " ";
    path += point;
    segment += point;
    if (start)
      svg.append(svgElement("circle", { cx: x(row.unix), cy: y(value), r: 2 }));
    previous = row;
  }
  closeArea();
  svg.append(
    svgElement("path", { d: area, fill: "currentColor", opacity: ".075" }),
  );
  svg.append(
    svgElement("path", {
      d: path,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "vector-effect": "non-scaling-stroke",
    }),
  );
  const cursor = svgElement("line", { y1: 4, y2: 126, class: "engine-cursor" });
  svg.append(cursor);
  return {
    svg,
    peak,
    ceiling,
    mark(t) {
      cursor.setAttribute("x1", x(t));
      cursor.setAttribute("x2", x(t));
    },
  };
}
function availableMetrics(samples) {
  const sections = groups.map(([label, items]) => [
    label,
    items.map(([id, title, unit]) => ({ id, title, unit, read: (s) => s[id] })),
  ]);
  const devices = new Map();
  for (const sample of samples)
    for (const gpu of sample.gpus ?? []) devices.set(gpu.uuid, gpu);
  for (const [uuid, device] of devices) {
    const label = device.index == null ? uuid : "GPU " + device.index;
    sections.push([
      label + (device.name ? " · " + device.name : "") + " · 整卡",
      [
        ["utilization_percent", "计算利用率", "%"],
        ["used_mib", "已用显存", "GiB"],
        ["memory_utilization_percent", "显存读写忙碌率", "%"],
        ["temperature_c", "温度", "°C"],
        ["power_w", "板卡功耗", "W"],
      ].map(([field, title, unit]) => ({
        id: uuid + "/" + field,
        title,
        unit,
        read(sample) {
          const value = sample.gpus?.find((g) => g.uuid === uuid)?.[field];
          return field === "used_mib" && value != null ? value / 1024 : value;
        },
      })),
    ]);
  }
  return sections
    .map(([label, items]) => [
      label,
      items.filter((metric) => samples.some((s) => metric.read(s) != null)),
    ])
    .filter(([, items]) => items.length);
}
function nearestIndex(samples, target) {
  let low = 0,
    high = samples.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (samples[mid].unix < target) low = mid + 1;
    else high = mid;
  }
  return low > 0 && target - samples[low - 1].unix < samples[low].unix - target
    ? low - 1
    : low;
}

export function renderEnginePerformance(
  root,
  data,
  heading = "实例性能",
  deploymentHref = "",
) {
  const samples = data.samples ?? [],
    last = samples.at(-1),
    prior = root.querySelector(".engine-performance");
  const saved = Number(prior?.dataset.time);
  let position =
    last && saved ? nearestIndex(samples, saved) : samples.length - 1;
  const focused = prior?.contains(document.activeElement)
    ? document.activeElement.dataset.focus
    : null;
  const panel = el("section");
  panel.className = "engine-performance";
  const header = el("header");
  header.className = "engine-heading";
  header.append(el("h3", heading));
  const stamp = el("small");
  if (last)
    stamp.textContent =
      "最近采样 " +
      new Date(last.unix * 1000).toLocaleString("zh-CN", { hour12: false });
  header.append(stamp);
  panel.append(header);
  const sections = availableMetrics(samples);
  if (!sections.length) {
    const empty = el("div");
    empty.className = "engine-empty";
    const icon = svgElement("svg", {
      viewBox: "0 0 40 40",
      "aria-hidden": "true",
    });
    icon.append(
      svgElement("path", {
        d: "M5 25h8l5-12 6 17 4-9h7",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 2,
      }),
    );
    empty.append(
      icon,
      el("h4", "所选时段没有性能样本"),
      el("p", data.error || "实例上报指标后即可查看趋势。"),
    );
    if (deploymentHref) {
      const link = el("a", "查看部署实例 →");
      link.href = deploymentHref;
      empty.append(link);
    }
    panel.append(empty);
    root.replaceChildren(panel);
    return;
  }
  if (data.error) panel.append(el("p", "当前采集状态 · " + data.error));
  const grid = el("div");
  grid.className = "engine-charts";
  panel.append(grid);
  const cards = [],
    gpuItems = [];
  const categories = sections.filter(([, items]) => !items[0].id.includes("/"));
  for (const [device, items] of sections) {
    if (items[0].id.includes("/"))
      for (const metric of items) gpuItems.push({ ...metric, device });
  }
  if (gpuItems.length) categories.push(["GPU 设备", gpuItems]);
  function inspect(index) {
    position = index;
    const sample = samples[index];
    panel.dataset.time = index === samples.length - 1 ? "" : sample.unix;
    for (const card of cards) card.update(sample, index);
  }
  for (const [category, metrics] of categories) {
    const figure = el("figure");
    figure.className = "engine-chart";
    grid.append(figure);
    const caption = el("figcaption"),
      top = el("div"),
      select = el("select"),
      amount = el("strong"),
      hint = el("small"),
      reading = el("div");
    const field = el("h4", category);
    top.append(field, select);
    select.dataset.focus = category + "-select";
    select.setAttribute("aria-label", category + "指标");
    let parent = select,
      currentDevice;
    for (const metric of metrics) {
      if (metric.device && metric.device !== currentDevice) {
        currentDevice = metric.device;
        parent = el("optgroup");
        parent.label = currentDevice;
        select.append(parent);
      }
      const option = new Option(
        metric.device
          ? metric.device.split(" · ")[0] + " · " + metric.title
          : metric.title,
        metric.id,
      );
      parent.append(option);
    }
    const priorValue = prior?.querySelector(
      '[data-focus="' + CSS.escape(select.dataset.focus) + '"]',
    )?.value;
    if (metrics.some((m) => m.id === priorValue)) select.value = priorValue;
    reading.className = "engine-reading";
    reading.append(amount, hint);
    caption.append(top, reading);
    const plot = el("div"),
      axis = el("div"),
      ticks = el("div"),
      canvas = el("div"),
      time = el("time");
    plot.className = "engine-plot";
    canvas.className = "engine-canvas";
    ticks.className = "engine-ticks";
    axis.className = "engine-axis";
    plot.tabIndex = 0;
    plot.dataset.focus = category + "-plot";
    plot.setAttribute("role", "slider");
    plot.setAttribute("aria-label", category + "采样时间");
    plot.setAttribute("aria-valuemin", "0");
    plot.setAttribute("aria-valuemax", samples.length - 1);
    plot.append(ticks, canvas);
    axis.append(
      el("span", clock(samples[0].unix)),
      time,
      el("span", clock(last.unix)),
    );
    figure.append(caption, plot, axis);
    let metric, graph;
    function update(sample, index) {
      const text = format(metric.read(sample), metric.unit);
      amount.textContent = text;
      time.textContent = index === samples.length - 1 ? "" : clock(sample.unix);
      plot.setAttribute("aria-valuenow", index);
      plot.setAttribute("aria-valuetext", clock(sample.unix) + " · " + text);
      graph.mark(sample.unix);
    }
    function draw() {
      metric = metrics.find((item) => item.id === select.value);
      graph = trend(samples, metric);
      canvas.replaceChildren(graph.svg);
      hint.textContent = "峰值 " + format(graph.peak, metric.unit);
      ticks.replaceChildren(
        ...[graph.ceiling, graph.ceiling / 2, 0].map((n) =>
          el(
            "span",
            Number(n.toPrecision(3)).toLocaleString("zh-CN", {
              maximumSignificantDigits: 3,
            }),
          ),
        ),
      );
      update(samples[position], position);
    }
    plot.onpointermove = plot.onpointerdown = (e) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width)
        inspect(
          nearestIndex(
            samples,
            samples[0].unix +
              (last.unix - samples[0].unix) *
                Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
          ),
        );
    };
    plot.onkeydown = (e) => {
      const next = {
        Home: 0,
        End: samples.length - 1,
        ArrowLeft: position - 1,
        ArrowRight: position + 1,
      }[e.key];
      if (next != null) {
        e.preventDefault();
        inspect(Math.min(samples.length - 1, Math.max(0, next)));
      }
    };
    cards.push({ update });
    select.onchange = draw;
    draw();
  }
  inspect(position);
  root.replaceChildren(panel);
  if (focused)
    panel
      .querySelector('[data-focus="' + CSS.escape(focused) + '"]')
      ?.focus({ preventScroll: true });
}
