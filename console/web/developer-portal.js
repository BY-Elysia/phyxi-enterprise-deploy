import { performanceSummary, measurement } from "./performance.js";
import { renderGuide } from "./api-guide.js";

const $ = (id) => document.getElementById(id);
const make = (tag, text) =>
  Object.assign(document.createElement(tag), { textContent: text });
const hash = new URLSearchParams(location.hash.slice(1));
let activation = hash.get("activate"),
  projects = [],
  selection = 0,
  generation = 0;
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
async function request(action, body) {
  const response = await fetch(
    "./portal/" + action,
    body === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Phyxi-Portal": "1",
          },
          body: JSON.stringify(body),
          cache: "no-store",
        },
  );
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && action !== "login") signInForm();
    throw Error(result.error || "请求失败");
  }
  return result;
}
function signInForm() {
  generation++;
  projects = [];
  $("account").textContent = "";
  $("home").hidden = $("logout").hidden = true;
  $("guide").replaceChildren();
  $("downloads").replaceChildren();
  $("list").replaceChildren();
  $("usage-result").replaceChildren();
  if ($("dialog").open) $("dialog").close();
  $("welcome").hidden = false;
  $("error").textContent = "";
  $("password").autocomplete = activation ? "new-password" : "current-password";
  $("title").textContent = activation ? "激活团队成员账号" : "成员登录";
  $("login-note").hidden = !activation;
  $("signin").textContent = activation ? "激活并登录" : "登录";
}
let usageSequence = 0;
function tab(name) {
  for (const key of ["keys", "docs", "usage"]) {
    $(key).hidden = key !== name;
    $(key + "-tab").setAttribute(
      "aria-current",
      key === name ? "page" : "false",
    );
  }
  if (name === "usage" && !$("resources").hidden) loadUsage();
}
async function loadUsage() {
  const version = generation,
    sequence = ++usageSequence,
    out = $("usage-result");
  out.textContent = "读取中…";
  try {
    const data = await request("usage", {
      ...scope(),
      days: Number($("usage-days").value),
    });
    if (version !== generation || sequence !== usageSequence) return;
    const section = (title, headers, rows) => {
      const part = make("section", "");
      part.append(make("h3", title));
      if (!rows.length) {
        part.append(make("p", "此时段暂无推理请求"));
        return part;
      }
      const wrap = make("div", "");
      wrap.className = "usage-table";
      const table = make("table", ""),
        head = table.createTHead().insertRow(),
        body = table.createTBody();
      for (const h of headers) head.append(make("th", h));
      for (const values of rows) {
        const row = body.insertRow();
        for (const value of values) row.insertCell().textContent = value ?? "—";
      }
      wrap.append(table);
      part.append(wrap);
      return part;
    };
    out.replaceChildren(
      performanceSummary(data.totals),
      section(
        "密钥用量",
        ["密钥", "推理请求", "输入 Token", "输出 Token"],
        data.keys.map((k) => [
          (k.label || "密钥") + " · " + (k.group_id || "").slice(-8),
          k.requests,
          k.input_tokens,
          k.output_tokens,
        ]),
      ),
      section(
        "最近调用（最多 30 条）",
        [
          "时间",
          "模型",
          "状态",
          "首 Token 延迟",
          "首段推理",
          "首段正文",
          "输入 / 输出 Token",
          "结束原因",
          "估算生成速度",
          "总耗时",
          "请求 ID",
        ],
        data.recent.map((r) => [
          new Date(r.time * 1000).toLocaleString(),
          r.model,
          [r.status, r.reason].filter(Boolean).join(" · "),
          measurement(r.ttft_us == null ? null : r.ttft_us / 1000, "ms"),
          measurement(
            r.reasoning_us == null ? null : r.reasoning_us / 1000,
            "ms",
          ),
          measurement(r.content_us == null ? null : r.content_us / 1000, "ms"),
          (r.input_tokens ?? "—") + " / " + (r.output_tokens ?? "—"),
          r.finish_reason
            ?.split(", ")
            .map(
              (k) =>
                ({
                  stop: "正常结束",
                  length: "达到长度上限",
                  tool_calls: "调用工具",
                  function_call: "调用函数",
                  content_filter: "内容过滤",
                  error: "错误",
                  abort: "中止",
                  other: "其他",
                })[k] || k,
            )
            .join("、"),
          measurement(r.generation_tps, "Token/s"),
          measurement(r.duration_ms, "ms"),
          r.id,
        ]),
      ),
    );
  } catch (e) {
    if (version === generation && sequence === usageSequence)
      out.textContent = e.message;
  }
}
function download(label, file, data) {
  const btn = make("button", label);
  btn.onclick = () => {
    const a = document.createElement("a");
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    );
    a.href = url;
    a.download = file;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return btn;
}
function keyList(keys) {
  const list = $("list");
  if (!keys.length) {
    const empty = make("p", "暂无密钥");
    empty.className = "empty";
    list.replaceChildren(empty);
    return;
  }
  const table = document.createElement("table"),
    head = table.createTHead().insertRow();
  for (const label of ["名称", "尾号", "状态", "近 7 天调用", "最近使用", ""])
    head.append(make("th", label));
  const body = table.createTBody();
  for (const k of keys) {
    const row = body.insertRow(),
      statuses = {
        active: "有效",
        revoked: "已撤销",
        pending: "待领取",
        expired: "已过期",
      };
    row.insertCell().textContent = k.label;
    row.insertCell().textContent = k.suffix ? "•••• " + k.suffix : "—";
    const status = make("span", statuses[k.status] || k.status);
    status.className = "key-state";
    status.dataset.status = k.status;
    row.insertCell().append(status);
    row.insertCell().textContent = k.recent_calls;
    row.insertCell().textContent = k.last_used
      ? new Date(k.last_used * 1000).toLocaleString()
      : "—";
    row.cells[3].dataset.label = head.cells[3].textContent;
    row.cells[4].dataset.label = head.cells[4].textContent;
    const action = row.insertCell();
    if (["active", "pending"].includes(k.status)) {
      const btn = make("button", "撤销");
      btn.onclick = async () => {
        if (!confirm("撤销「" + k.label + "」？")) return;
        btn.disabled = true;
        try {
          await request("revoke-key", { id: k.id });
          await loadProject();
        } catch (e) {
          $("error").textContent = e.message;
          btn.disabled = false;
        }
      };
      action.append(btn);
    }
  }
  list.replaceChildren(table);
}
function scope() {
  const { workspace, member } = projects[selection];
  return { workspace, member };
}
async function loadProject() {
  const version = ++generation;
  $("resources").hidden = true;
  $("error").textContent = "";
  $("state").textContent = $("model").textContent = "";
  if (!projects.length) return;
  try {
    const { doc, openapi, keys } = await request("project", scope());
    if (version !== generation) return;
    keyList(keys);
    $("endpoint").value = doc.client.base_url;
    $("copy-endpoint").textContent = "复制地址";
    $("guide").replaceChildren(renderGuide(doc, { portal: true }));
    $("downloads").replaceChildren(
      download("下载 OpenAPI", "openapi.json", openapi),
      download("下载 OpenCode 配置", "opencode.json", doc.client.opencode_v2),
    );
    $("model").textContent = doc.client.model;
    $("state").textContent = doc.status_label;
    $("state").dataset.ready = String(doc.status === "ready");
    $("resources").hidden = false;
    if (!$("usage").hidden) loadUsage();
  } catch (e) {
    if (version === generation) $("error").textContent = e.message;
  }
}
async function home() {
  const me = await request("me");
  projects = me.projects;
  selection = 0;
  $("account").textContent = me.login;
  $("logout").hidden = $("home").hidden = false;
  $("welcome").hidden = true;
  $("avatar").textContent = Array.from(me.login)[0]?.toUpperCase() || "";
  $("scope-name").textContent =
    projects.length === 1 ? projects[0].team + " / " + projects[0].name : "";
  $("keys-tab").disabled =
    $("usage-tab").disabled =
    $("docs-tab").disabled =
      !projects.length;
  $("projects").replaceChildren(
    ...projects.map((p, i) => new Option(p.team + " / " + p.name, i)),
  );
  $("choice").hidden = projects.length <= 1;
  $("single").textContent = projects.length ? "" : "暂无已授权的 API 项目";
  tab("keys");
  await loadProject();
}
$("auth").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("signin"),
    err = $("auth").querySelector("[role=alert]");
  btn.disabled = true;
  err.textContent = "";
  try {
    await request("login", {
      login: $("login").value.trim(),
      password: $("password").value,
      activation,
    });
    activation = null;
    $("auth").reset();
    await home();
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};
$("projects").onchange = () => {
  selection = Number($("projects").value);
  loadProject();
};
$("keys-tab").onclick = () => tab("keys");
$("usage-tab").onclick = () => tab("usage");
$("usage-days").onchange = loadUsage;
$("docs-tab").onclick = () => tab("docs");
$("logout").onclick = async () => {
  try {
    await request("logout", {});
    signInForm();
  } catch (e) {
    $("error").textContent = e.message;
  }
};
$("create").onclick = () => {
  $("key-form").hidden = false;
  $("reveal").hidden = true;
  $("key-form").reset();
  $("key-form").querySelector("[role=alert]").textContent = "";
  $("dialog").setAttribute("aria-labelledby", "dialog-title");
  $("dialog").showModal();
  $("label").focus();
};
$("cancel").onclick = $("done").onclick = () => $("dialog").close();
$("dialog").onclose = () => {
  $("secret").value = "";
  $("copy").textContent = "复制密钥";
};
$("key-form").onsubmit = async (e) => {
  e.preventDefault();
  const submit = e.submitter;
  submit.disabled = $("cancel").disabled = true;
  $("dialog").oncancel = (e) => e.preventDefault();
  try {
    const key = "pw_" + hex(crypto.getRandomValues(new Uint8Array(32)));
    await request("create-key", {
      ...scope(),
      label: $("label").value.trim(),
      digest: hex(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
      ),
      suffix: key.slice(-4),
    });
    $("secret").value = key;
    $("key-form").hidden = true;
    $("reveal").hidden = false;
    $("dialog").setAttribute("aria-labelledby", "reveal-title");
    $("secret").focus();
    $("secret").select();
    await loadProject();
  } catch (e) {
    $("key-form").querySelector("[role=alert]").textContent = e.message;
  } finally {
    submit.disabled = $("cancel").disabled = false;
    $("dialog").oncancel = null;
  }
};
$("copy-endpoint").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("endpoint").value);
    $("copy-endpoint").textContent = "已复制";
  } catch {
    $("endpoint").select();
  }
};
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("secret").value);
    $("copy").textContent = "已复制";
  } catch {
    $("secret").select();
  }
};
// Draw once per cover size so the artwork stays crisp without an animation loop.
const canvas = $("mesh");
new ResizeObserver(() => {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);
  function point(u, v) {
    const ridge = Math.exp(-((v - 0.42 * Math.sin(2.1 * u)) ** 2) / 0.35);
    const z =
      ridge * (0.36 + 0.22 * Math.cos(2.4 * u - 0.6)) +
      0.08 * Math.sin(3 * u + 2 * v);
    return [
      width * (0.5 + 0.48 * u + 0.16 * v),
      height * 0.64 + width * (0.1 * u + 0.16 * v - 0.66 * z),
    ];
  }
  function line(fixed, cross) {
    ctx.beginPath();
    for (let i = 0; i <= 150; i++) {
      const t = -1.75 + (3.5 * i) / 150;
      const [x, y] = cross ? point(fixed, t) : point(t, fixed);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = "rgba(197,221,248,.48)";
  for (let i = 0; i <= 85; i++) line(-1.4 + (2.8 * i) / 85, false);
  ctx.strokeStyle = "rgba(147,190,227,.19)";
  for (let i = 0; i <= 60; i++) line(-1.7 + (3.4 * i) / 60, true);
}).observe(canvas);
if (hash.has("invite"))
  location.replace(location.pathname + "?legacy=1" + location.hash);
else if (activation) {
  history.replaceState(null, "", location.pathname);
  signInForm();
} else
  home().catch((e) => {
    signInForm();
    if (e.message !== "请登录开发者中心") $("error").textContent = e.message;
  });
