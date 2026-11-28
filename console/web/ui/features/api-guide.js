// The console and member portal show the same published API contract.
export function renderGuide(doc, { portal = false, admin = false } = {}) {
  const el = (tag, text = "") => {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  };
  const host = el("section"),
    root = host.attachShadow({ mode: "open" });
  host.classList.toggle("portal", portal || admin);
  const css = el(
    "style",
    `
    :host{display:block;color:#152943;font:14px/1.6 system-ui}*{box-sizing:border-box}
    article{background:white;border:1px solid #dce2eb;border-radius:8px;overflow:hidden}
    header,section{padding:20px 24px}header{background:#f5f8fc;border-bottom:1px solid #dce2eb}h2,h3,p{margin:0}h2{font-size:22px}h3{font-size:16px;margin-bottom:8px}p,dt{color:#52637b}dl{display:flex;gap:24px;flex-wrap:wrap;margin:12px 0 0}dd{margin:0;font-weight:600}
    nav{display:flex;gap:14px;flex-wrap:wrap;align-items:center}button{font:inherit;cursor:pointer;border:1px solid #cbd5e1;border-radius:4px;padding:4px 10px;background:white;color:#183354}button:focus-visible{outline:2px solid #4185e0}
    .address{display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid #d5dee8;border-radius:5px;background:#fff;padding:6px 10px}code,pre{font:13px/1.6 ui-monospace,monospace;overflow-wrap:anywhere}
    .sample{margin-top:12px;border:1px solid #dce2e8;border-radius:6px;overflow:hidden;background:#f8f9fa;color:#28313c}
    .sample nav{padding:6px 10px;background:white;border-bottom:1px solid #dce2e8;gap:4px}
    .sample button{border-color:transparent;background:transparent;color:#505c69}
    .sample button:hover{background:#f2f4f6}
    .sample button[aria-pressed=true]{background:#eaf1f8;color:#224e76;font-weight:600;box-shadow:inset 0 -2px #436d94}
    .sample nav button:last-child{margin-left:auto}
    .sample pre{padding:14px;margin:0;white-space:pre-wrap}
    details{padding:14px 24px;border-top:1px solid #e3e9f0}summary{cursor:pointer;font-weight:600}details p{margin:7px 0}section+section{padding-top:0}@media(max-width:620px){header,section,details{padding:14px}.sample nav{flex-wrap:wrap}.address{align-items:flex-start}}
    :host(.portal){color:var(--ink);font:inherit}
    :host(.portal) article{border:0;overflow:visible}
    :host(.portal) header,:host(.portal) section{padding:0;background:transparent;border:0}
    :host(.portal) h2{font-size:clamp(24px,3vw,29px);line-height:1.3;letter-spacing:-.04em}
    :host(.portal) dl{margin-top:14px;gap:20px}
    :host(.portal) dl div{display:flex;gap:6px;font-size:13px}
    :host(.portal) :is(p,dt){color:var(--muted)}
    :host(.portal) section{margin-top:28px}
    :host(.portal) h3{font-size:15px}
    :host(.portal) button{color:var(--ink);border-color:var(--line);border-radius:6px;font-size:13px}
    :host(.portal) .address{background:var(--wash);border-color:var(--line);border-radius:7px;align-items:center}
    :host(.portal) .address+p{margin-top:7px;font-size:13px}
    :host(.portal) .sample{border-color:var(--line);border-radius:8px}
    :host(.portal) .sample button{border-color:transparent}
    :host(.portal) .sample button[aria-pressed=true]{background:#eaeced;color:#202123;box-shadow:none}
    :host(.portal) details{margin-top:24px;padding:14px 0;border-color:var(--line)}
  `,
  );
  const article = el("article"),
    head = el("header");
  head.append(el("h2", "模型 API 快速开始"));
  const facts = el("dl");
  for (const [label, value] of [
    ...(portal
      ? []
      : [
          ["服务模型", doc.client.model],
          ["状态", doc.status_label],
        ]),
    ["上下文", doc.context ? doc.context + " tokens" : "未知"],
    ["项目版本", doc.revision],
  ]) {
    const item = el("div");
    item.append(el("dt", label), el("dd", value));
    facts.append(item);
  }
  head.append(facts);
  const copy = (text, title) => {
    const b = el("button", title);
    b.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text());
        b.textContent = "已复制";
      } catch {
        b.textContent = "请选择文本复制";
      }
    };
    return b;
  };
  const access = el("section"),
    addr = el("div");
  addr.className = "address";
  addr.append(
    el("code", doc.client.base_url),
    copy(() => doc.client.base_url, "复制地址"),
  );
  access.append(
    el("h3", "连接地址"),
    addr,
    el("p", "将个人密钥保存到环境变量 " + doc.client.credential_env + "。"),
  );
  const sample = el("section"),
    block = el("div"),
    nav = el("nav"),
    code = el("pre");
  block.className = "sample";
  for (const [key, label] of [
    ["curl", "curl"],
    ["python", "Python"],
    ["request.json", "JSON"],
    ["stream", "流式请求"],
  ]) {
    const b = el("button", label);
    nav.append(b);
    b.onclick = () => {
      for (const tab of nav.querySelectorAll("[aria-pressed]"))
        tab.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-pressed", "true");
      const v = doc.examples[key];
      code.textContent = typeof v === "string" ? v : JSON.stringify(v, null, 2);
    };
    b.setAttribute("aria-pressed", "false");
  }
  nav.firstChild.click();
  nav.append(copy(() => code.textContent, "复制示例"));
  block.append(nav, code);
  sample.append(
    el("h3", "发送第一个请求"),
    el("code", "POST /chat/completions"),
    block,
  );
  const ref = el("details");
  ref.append(el("summary", "模型能力与错误码"));
  const caps = {
      text: "文本",
      tools: "工具调用",
      images: "图片理解",
      code: "代码修复",
    },
    state = { configured: "已配置", verified: "已验收", unknown: "未确认" };
  ref.append(
    el(
      "p",
      Object.entries(doc.capabilities)
        .map(([k, v]) => caps[k] + " · " + state[v])
        .join("　"),
    ),
  );
  for (const [k, v] of Object.entries(doc.errors))
    ref.append(el("p", k + "　" + v));
  article.append(head, access, sample, ref);
  root.append(css, article);
  return host;
}
