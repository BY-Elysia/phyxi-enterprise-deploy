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
    :host{display:block;color:#0a1a3a;font:14px/1.6 system-ui,-apple-system,sans-serif}*{box-sizing:border-box}
    article{background:white;border:1px solid #d7dbe2;border-radius:10px;overflow:hidden}
    header,section{padding:22px 24px}header{background:#f7f8fa;border-bottom:1px solid #d7dbe2}
    h2,h3,p{margin:0}h2{font-size:21px;font-weight:650;letter-spacing:-.03em;color:#0a1a3a}
    h3{font-size:15px;font-weight:600;margin-bottom:10px;color:#0a1a3a}
    p,dt{color:#5b6b80}
    dl{display:flex;gap:12px 24px;flex-wrap:wrap;margin:14px 0 0}
    dl div{display:inline-flex;align-items:baseline;gap:8px;padding:4px 10px;border-radius:5px;background:#fff;border:1px solid #e2e6ed;font-size:12px}
    dd{margin:0;font-weight:600;color:#0a1a3a;font-variant-numeric:tabular-nums}
    nav{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
    button{font:inherit;font-size:12px;cursor:pointer;border:1px solid #cbd5e1;border-radius:5px;padding:5px 11px;background:white;color:#183354;transition:background .15s,border-color .15s,color .15s}
    button:hover{background:#f1f5f9;border-color:#94a3b8}
    button:focus-visible{outline:2px solid #cb4b16;outline-offset:2px}
    button[data-copied="true"]{color:#19855f;border-color:#9bd5bc;background:#edf7f1}
    .address{display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid #d7dbe2;border-radius:7px;background:#f7f8fa;padding:8px 12px}
    .endpoint-method{display:inline-block;padding:2px 7px;border-radius:4px;background:#0a1a3a;color:#fff;font:600 11px/1.5 ui-monospace,monospace;letter-spacing:.04em;margin-right:8px}
    .endpoint-bar{display:flex;align-items:center;gap:6px;margin-bottom:10px;font-size:12px;color:#5b6b80}
    code,pre{font:13px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
    .sample{margin-top:10px;border:1px solid #1e293b;border-radius:8px;overflow:hidden;background:#0f172a;color:#e2e8f0}
    .sample nav{padding:8px 12px;background:#162033;border-bottom:1px solid #243249;gap:4px}
    .sample button{border-color:transparent;background:transparent;color:#94a3b8;padding:5px 10px;border-radius:5px}
    .sample button:hover{background:#223047;color:#f8fafc}
    .sample button[aria-pressed=true]{background:#273752;color:#ffffff;font-weight:600;box-shadow:inset 0 -2px #cb4b16}
    .sample nav button:last-child{margin-left:auto;border:1px solid #334155;color:#cbd5e1;background:#1e293b}
    .sample nav button:last-child:hover{background:#334155;color:#fff}
    .sample nav button:last-child[data-copied="true"]{border-color:#22c55e;color:#86efac;background:#052e16}
    .sample pre{padding:16px 18px;margin:0;white-space:pre-wrap;color:#e2e8f0;font-size:12.5px}
    details{padding:16px 24px;border-top:1px solid #e3e9f0}
    summary{cursor:pointer;font-weight:600;color:#0a1a3a}
    .cap-grid{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 14px}
    .cap-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:5px;font-size:12px;border:1px solid #dde2e9;background:#f7f8fa;color:#344762}
    .cap-pill[data-state=verified]{background:#edf7f1;border-color:#c6e6d5;color:#186a4c}
    .cap-pill[data-state=configured]{background:#eff4ff;border-color:#cfdcf8;color:#1e4d8c}
    .error-table{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px}
    .error-table td{padding:7px 10px;border-bottom:1px solid #edf0f5;color:#475569}
    .error-table td:first-child{width:84px;font:600 12px ui-monospace,monospace;color:#0a1a3a;white-space:nowrap}
    .error-table tr:last-child td{border-bottom:0}
    section+section{padding-top:0}
    @media(max-width:620px){header,section,details{padding:14px}.sample nav{flex-wrap:wrap}.address{align-items:flex-start;flex-wrap:wrap}}
    :host(.portal){color:var(--ink,#0a1a3a);font:inherit}
    :host(.portal) article{border:0;overflow:visible}
    :host(.portal) header,:host(.portal) section{padding:0;background:transparent;border:0}
    :host(.portal) h2{font-size:clamp(22px,2.6vw,27px);line-height:1.3;letter-spacing:-.04em}
    :host(.portal) dl{margin-top:14px;gap:10px}
    :host(.portal) :is(p,dt){color:var(--muted,#5b6b80)}
    :host(.portal) section{margin-top:26px}
    :host(.portal) h3{font-size:15px}
    :host(.portal) .address{background:var(--wash,#f5f7f8);border-color:var(--line,#dce1e5);border-radius:7px;align-items:center}
    :host(.portal) .address+p{margin-top:8px;font-size:13px}
    :host(.portal) details{margin-top:24px;padding:14px 0;border-color:var(--line,#dce1e5)}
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
    ["项目版本", "v" + doc.revision],
  ]) {
    const item = el("div");
    item.append(el("dt", label), el("dd", value));
    facts.append(item);
  }
  head.append(facts);

  const copy = (text, title) => {
    const b = el("button", title);
    b.type = "button";
    b.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text());
        b.dataset.copied = "true";
        b.textContent = "已复制";
        setTimeout(() => {
          if (b.isConnected) {
            delete b.dataset.copied;
            b.textContent = title;
          }
        }, 1800);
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
    b.type = "button";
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
  const endpointBar = el("div");
  endpointBar.className = "endpoint-bar";
  const methodTag = el("span", "POST");
  methodTag.className = "endpoint-method";
  endpointBar.append(methodTag, el("code", "/chat/completions"));
  sample.append(el("h3", "发送第一个请求"), endpointBar, block);

  const ref = el("details");
  ref.append(el("summary", "模型能力与错误码"));
  const caps = {
      text: "文本",
      tools: "工具调用",
      images: "图片理解",
      code: "代码修复",
    },
    state = { configured: "已配置", verified: "已验收", unknown: "未确认" };
  const capGrid = el("div");
  capGrid.className = "cap-grid";
  for (const [k, v] of Object.entries(doc.capabilities)) {
    const pill = el("span", (caps[k] || k) + " · " + (state[v] || v));
    pill.className = "cap-pill";
    pill.dataset.state = v;
    capGrid.append(pill);
  }
  ref.append(capGrid);
  const errTable = el("table");
  errTable.className = "error-table";
  const tbody = errTable.createTBody();
  for (const [k, v] of Object.entries(doc.errors)) {
    const tr = tbody.insertRow();
    tr.insertCell().textContent = k;
    tr.insertCell().textContent = v;
  }
  ref.append(errTable);

  article.append(head, access, sample, ref);
  root.append(css, article);
  return host;
}
