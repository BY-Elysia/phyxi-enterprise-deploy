import { measurement } from "./performance.js";
import { renderAnalytics } from "./usage-analytics.js";
import { renderGuide } from "./api-guide.js";
// Administrator views for workspace access and usage.
function node(tag, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function field(label, type = "text") {
  const wrapper = node("label", label),
    input = node("input");
  input.type = type;
  wrapper.append(input);
  return { wrapper, input };
}
function table(labels, rows, { numericCols = [], compact = false } = {}) {
  const numSet = new Set(numericCols);
  const outer = node("div");
  outer.className = "table-scroll section" + (compact ? " is-compact-table" : "");
  const t = node("table");
  t.className = "parameter-table data-table";
  const tr = t.createTHead().insertRow();
  labels.forEach((name, idx) => {
    const th = node("th", name);
    if (numSet.has(idx)) th.className = "is-num";
    tr.append(th);
  });
  const body = t.createTBody();
  for (const row of rows) {
    const r = body.insertRow();
    row.forEach((v, idx) => {
      const cell = r.insertCell();
      if (numSet.has(idx)) cell.className = "is-num";
      if (v instanceof Node) cell.append(v);
      else cell.textContent = v ?? "—";
    });
  }
  outer.append(t);
  return outer;
}
function download(name, value) {
  const a = node("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const time = (n) => (n ? new Date(n * 1000).toLocaleString() : "—");
const ws = (id) => "/workspaces/" + encodeURIComponent(id);
function panel(title, action) {
  const section = node("section"),
    head = node("header");
  section.className = "project-panel";
  head.append(node("h3", title));
  if (action) head.append(action);
  section.append(head);
  return section;
}
function linkTo(text, href, external = false) {
  const link = node("a", text);
  link.href = href;
  if (external) {
    link.target = "_blank";
    link.rel = "noopener";
  }
  return link;
}
export function workspaceOverview(
  root,
  id,
  {
    api,
    button,
    edit,
    deployment,
    gateway,
    deploymentId,
    gatewayId,
    usageHref,
  },
) {
  const project = "#workspaces/" + encodeURIComponent(id);
  const layout = node("div");
  layout.className = "project-overview";
  const published = panel("已发布模型");
  published.classList.add("published-model");
  const state = node("div", "读取发布信息…");
  state.setAttribute("role", "status");
  published.append(state);
  const settings = panel("模型与网关", button("编辑项目", edit));
  for (const [label, kind, objectId, record] of [
    ["部署实例", "deployments", deploymentId, deployment],
    ["接入网关", "gateways", gatewayId, gateway],
  ]) {
    const row = node("div");
    row.className = "resource-line";
    row.append(
      node("span", label),
      record
        ? linkTo(record.name, "#" + kind + "/" + encodeURIComponent(objectId))
        : node("strong", "未配置"),
    );
    settings.append(row);
  }
  const access = panel("项目接入");
  function destination(label, href, summary) {
    const entry = linkTo(label, href);
    entry.className = "project-destination";
    entry.append(summary);
    access.append(entry);
  }
  const count = node("small");
  destination("团队与成员", project + "/members", count);
  destination("接口文档与示例", project + "/docs", node("small", "curl / Python / OpenCode"));
  destination("模型试跑", project + "/trial", node("small", "在线对话验证"));
  destination("查看调用记录", usageHref, node("small", "按成员查看"));
  layout.append(published, settings, access);
  root.append(layout);
  api(ws(id) + "/teams")
    .then((teams) => {
      count.textContent = teams.length + " 个团队";
    })
    .catch(() => {
      count.textContent = "查看团队";
    });
  api(ws(id) + "/release")
    .then((release) => {
      if (!layout.isConnected) return;
      const doc = release.published;
      state.replaceChildren();
      if (doc) {
        const model = node("div"),
          health = node("span", doc.status_label);
        model.className = "published-title";
        health.className = "project-health";
        health.dataset.ready = String(doc.status === "ready");
        model.append(node("h2", doc.client.model), health);
        const metadata = node(
          "p",
          [
            "版本 v" + doc.revision,
            doc.context && doc.context + " tokens 上下文",
          ]
            .filter(Boolean)
            .join("　·　"),
        );
        const endpoint = node("div"),
          address = node("code", doc.client.base_url);
        endpoint.className = "published-endpoint";
        const copy = button("复制地址", async () => {
          try {
            await navigator.clipboard.writeText(address.textContent);
            copy.dataset.copied = "true";
            copy.textContent = "已复制";
            setTimeout(() => {
              if (copy.isConnected) {
                delete copy.dataset.copied;
                copy.textContent = "复制地址";
              }
            }, 1800);
          } catch {
            const range = document.createRange();
            range.selectNodeContents(address);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            copy.textContent = "已选中地址";
          }
        });
        copy.className = "copy-btn";
        endpoint.append(node("span", "API 地址"), address, copy);
        state.append(model, metadata, endpoint);
        const portal = linkTo("打开开发者中心", doc.docs_url, true);
        portal.className = "portal-link";
        published.querySelector("header").append(portal);
      } else state.append(node("p", release.draft_error || "尚未发布模型"));
      if (release.changed)
        state.append(linkTo("查看待发布配置", project + "/docs"));
    })
    .catch((error) => {
      state.textContent = error.message;
    });
}
export async function workspaceMembers(root, id, api, button, confirm) {
  const box = node("section"),
    url = ws(id);
  root.append(box);
  let team = null,
    member = null,
    revision = 0;
  const teamsPath = url + "/teams";
  const peoplePath = () =>
    teamsPath + "/" + encodeURIComponent(team.id) + "/members";
  const memberPath = () => url + "/members/" + encodeURIComponent(member.id);
  function edit(title, input, submitText, save) {
    const dialog = node("dialog"),
      form = node("form");
    dialog.className = "compact-dialog";
    dialog.setAttribute("aria-label", title);
    const actions = node("div"),
      submit = node("button", submitText),
      error = node("p");
    actions.className = "actions section";
    submit.className = "primary";
    error.setAttribute("role", "alert");
    const cancel = button("取消", () => dialog.close());
    cancel.type = "button";
    actions.append(cancel, submit);
    form.append(node("h2", title), input.wrapper, error, actions);
    dialog.append(form);
    box.append(dialog);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.oncancel = (e) => {
      if (submit.disabled) e.preventDefault();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = cancel.disabled = true;
      try {
        await save(input.input.value.trim(), dialog, actions);
      } catch (err) {
        error.textContent = err.message;
        submit.disabled = cancel.disabled = false;
      }
    };
    dialog.showModal();
    input.input.focus();
  }
  function addPersonOrTeam() {
    const addingPerson = Boolean(team);
    const name = field(addingPerson ? "成员姓名或工号" : "团队名称");
    name.input.required = true;
    edit(
      addingPerson ? "添加成员" : "新建团队",
      name,
      addingPerson ? "添加" : "创建",
      async (value, dialog) => {
        const result = await api(addingPerson ? peoplePath() : teamsPath, {
          method: "POST",
          body: JSON.stringify({ name: value }),
        });
        dialog.close();
        if (!addingPerson) team = result;
        await refresh();
        if (addingPerson) await invite(result);
      },
    );
  }
  async function invite(person) {
    const { url: link } = await api(
      url + "/members/" + encodeURIComponent(person.id) + "/activation",
      { method: "POST" },
    );
    if (!box.isConnected) return;
    const dialog = node("dialog"),
      secret = field("一次性激活链接（24 小时有效）");
    dialog.className = "compact-dialog";
    dialog.setAttribute("aria-label", "邀请 " + person.name);
    secret.input.readOnly = true;
    secret.input.value = link;
    const actions = node("div");
    actions.className = "actions section";
    const copy = button("复制链接", async () => {
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = "已复制";
      } catch {
        secret.input.select();
      }
    });
    actions.append(
      copy,
      button("完成", () => dialog.close()),
    );
    dialog.append(node("h2", "邀请 " + person.name), secret.wrapper, actions);
    box.append(dialog);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.showModal();
    secret.input.select();
  }
  async function linkTeam(currentTeams) {
    const all = await api("/teams"),
      choices = all.filter((t) => !currentTeams.some((c) => c.id === t.id));
    const wrapper = node("label", "团队"),
      input = node("select");
    for (const t of choices)
      input.append(
        new Option(t.origin ? t.name + " · " + t.origin : t.name, t.id),
      );
    if (!choices.length) input.append(new Option("暂无其他团队", ""));
    input.required = true;
    wrapper.append(input);
    edit("授权已有团队", { wrapper, input }, "授权", async (value, dialog) => {
      await api(url + "/grants/" + encodeURIComponent(value), {
        method: "PUT",
      });
      dialog.close();
      await refresh();
    });
  }
  async function editGrants() {
    const target = team;
    const projects = await api(
      "/teams/" + encodeURIComponent(target.id) + "/projects",
    );
    if (!box.isConnected || team !== target) return;
    const dialog = node("dialog"),
      items = node("div"),
      error = node("p");
    dialog.className = "compact-dialog";
    dialog.setAttribute("aria-label", "项目权限");
    error.setAttribute("role", "alert");
    for (const p of projects) {
      const row = node("label"),
        checkbox = node("input");
      checkbox.type = "checkbox";
      checkbox.checked = Boolean(p.granted);
      row.className = "team-project-choice";
      row.append(checkbox, document.createTextNode(p.name));
      items.append(row);
      checkbox.onchange = async () => {
        const granting = checkbox.checked;
        if (
          !granting &&
          !window.confirm(
            "取消对「" + p.name + "」的授权？此项目的现有密钥将失效。",
          )
        ) {
          checkbox.checked = true;
          return;
        }
        checkbox.disabled = true;
        error.textContent = "";
        try {
          await api(ws(p.id) + "/grants/" + encodeURIComponent(target.id), {
            method: granting ? "PUT" : "DELETE",
          });
          p.granted = granting;
        } catch (e) {
          checkbox.checked = !granting;
          error.textContent = e.message;
        } finally {
          checkbox.disabled = false;
        }
      };
    }
    dialog.append(
      node("h2", "项目权限"),
      items,
      error,
      button("完成", () => dialog.close()),
    );
    box.append(dialog);
    dialog.onclose = () => {
      dialog.remove();
      if (!projects.find((p) => p.id === id)?.granted) {
        team = null;
        member = null;
      }
      refresh().catch((e) => (box.textContent = e.message));
    };
    dialog.showModal();
  }
  function back(label, go) {
    const link = button(label, async () => {
      go();
      await refresh();
    });
    link.className = "member-action member-back";
    return link;
  }
  async function change(path, title, description, method = "DELETE") {
    if (await confirm({ title, description, danger: method === "DELETE" })) {
      await api(path, { method });
      await refresh();
    }
  }
  async function refresh() {
    const current = ++revision;
    const rows = await api(
      member ? memberPath() + "/keys" : team ? peoplePath() : teamsPath,
    );
    if (!box.isConnected || current !== revision) return;
    if (member) {
      const actions = node("div");
      actions.className = "actions";
      if (member.enabled && !member.activated)
        actions.append(button("生成激活链接", () => invite(member)));
      const verb = member.enabled ? "停用成员" : "启用成员";
      actions.append(
        button(verb, async () => {
          if (
            !(await confirm({
              title: verb + "「" + member.name + "」？",
              description: member.enabled
                ? "此成员在本团队所有项目的密钥和激活链接将失效。"
                : "启用后成员可登录开发者中心。",
              danger: Boolean(member.enabled),
            }))
          )
            return;
          await api(memberPath(), {
            method: member.enabled ? "DELETE" : "PUT",
          });
          member = { ...member, enabled: !member.enabled };
          await refresh();
        }),
      );
      actions.append(
        button("移出团队", async () => {
          if (
            !(await confirm({
              title: "移出「" + member.name + "」？",
              description: "该成员在本团队所有项目的密钥和激活链接将失效。",
              danger: true,
            }))
          )
            return;
          await api(peoplePath() + "/" + encodeURIComponent(member.id), {
            method: "DELETE",
          });
          member = null;
          await refresh();
        }),
      );
      const list = panel(member.name, actions);
      list.classList.add("member-keys");
      const labels = {
        active: "有效",
        pending: "待领取",
        expired: "已过期",
        revoked: "已撤销",
      };
      if (rows.length)
        list.append(
          table(
            ["密钥名称", "状态", "创建时间", "密钥到期", "最近使用", ""],
            rows.map((k) => {
              let action = "";
              if (["active", "pending"].includes(k.status)) {
                const verb = k.status === "pending" ? "撤回链接" : "撤销密钥";
                action = button(verb, () =>
                  change(
                    url + "/keys/" + k.id,
                    verb + "「" + k.label + "」？",
                    k.status === "pending"
                      ? "此链接将立即失效。"
                      : "使用这把密钥的新请求将被拒绝。",
                  ),
                );
                action.className = "member-action";
              }
              const badge = node("span", labels[k.status]);
              badge.className = "member-state-pill";
              badge.dataset.state = k.status;
              return [
                k.label,
                badge,
                time(k.created),
                k.expires ? time(k.expires) : "长期有效",
                time(k.last_used),
                action,
              ];
            }),
          ),
        );
      else list.append(node("p", "暂无密钥"));
      box.replaceChildren(
        back("返回 " + team.name, () => {
          member = null;
        }),
        list,
      );
      return;
    }
    const add = button(team ? "添加成员" : "新建团队", addPersonOrTeam);
    add.className = "primary";
    const controls = node("div");
    controls.className = "actions";
    if (!team) controls.append(button("授权已有团队", () => linkTeam(rows)));
    else controls.append(button("项目权限", editGrants));
    controls.append(add);
    const list = panel(team ? team.name : "授权团队", controls);
    list.classList.add("member-directory");
    if (!rows.length) {
      const empty = node("div");
      empty.className = "directory-empty";
      empty.append(
        node("h4", team ? "暂无成员" : "暂无团队"),
        node(
          "p",
          team
            ? "添加成员后，复制激活链接发给本人。"
            : "新建团队邀请成员，或授权已有团队访问此项目。",
        ),
      );
      list.append(empty);
      if (team)
        list.append(
          button("删除空团队", async () => {
            if (
              !(await confirm({
                title: "删除「" + team.name + "」？",
                description: "此空团队将从所有已授权项目中删除。",
                danger: true,
              }))
            )
              return;
            await api(teamsPath + "/" + encodeURIComponent(team.id), {
              method: "DELETE",
            });
            team = null;
            await refresh();
          }),
        );
    } else if (team)
      list.append(
        table(
          ["成员", "账号状态", "密钥", "最近使用", ""],
          rows.map((person) => {
            const manage = button("管理成员", async () => {
              member = person;
              await refresh();
            });
            manage.className = "member-action";
            const status = !person.enabled
              ? "已停用"
              : [
                  person.keys && person.keys + " 把有效",
                  person.pending && person.pending + " 待领取",
                ]
                  .filter(Boolean)
                  .join(" · ") || "暂无密钥";
            const actions = node("div");
            actions.className = "member-row-actions";
            if (person.enabled && !person.activated) {
              actions.append(button("生成激活链接", () => invite(person)));
            }
            actions.append(manage);
            const accountBadge = node(
              "span",
              !person.enabled
                ? "已停用"
                : person.activated
                  ? person.login
                  : "待激活",
            );
            accountBadge.className = "member-state-pill";
            accountBadge.dataset.state = !person.enabled
              ? "disabled"
              : person.activated
                ? "active"
                : "pending";
            return [
              person.name,
              accountBadge,
              status,
              time(person.last_used),
              actions,
            ];
          }),
        ),
      );
    else
      list.append(
        table(
          ["团队名称", "成员数", ""],
          rows.map((item) => {
            const enter = button("查看成员", async () => {
              team = item;
              await refresh();
            });
            enter.className = "member-action";
            return [item.name, item.members, enter];
          }),
        ),
      );
    box.replaceChildren(
      ...(team
        ? [
            back("返回团队列表", () => {
              team = null;
            }),
          ]
        : []),
      list,
    );
  }
  try {
    await refresh();
  } catch (e) {
    box.textContent = e.message;
  }
}
export async function workspaceDocs(root, id, api, button, confirm) {
  const box = node("section");
  root.append(box);
  const path = ws(id) + "/release";
  const refresh = async () => {
    const v = await api(path);
    if (!box.isConnected) return;
    box.replaceChildren();
    const d = v.published;
    if (d) {
      const link = linkTo("打开开发者中心", d.docs_url, true);
      const exports = node("details"),
        files = node("div");
      exports.className = "project-downloads";
      exports.append(node("summary", "下载文档与客户端配置"));
      files.className = "project-files";
      for (const [label, filename, value] of [
        ["下载 OpenAPI", "openapi.json", v.openapi],
        ["下载接口文档", "workspace-docs.json", d],
        ["下载 OpenCode 配置", "opencode.json", d.client.opencode_v2],
        ["导出客户端配置", "phyxi-client-" + id + ".json", null],
      ])
        files.append(
          button(label, async () =>
            download(filename, value ?? (await api(ws(id) + "/export"))),
          ),
        );
      exports.append(files);
      const tools = node("div");
      tools.className = "docs-tools";
      tools.append(exports, link);
      box.append(tools, renderGuide(d, { admin: true }));
    }
    if (v.changed) {
      const pending = panel("待应用的接入配置");
      pending.classList.add("pending-release");
      box.prepend(pending);
      if (v.draft_error) {
        pending.append(node("p", v.draft_error));
        return;
      }
      const changes = [
        ["项目名称", d?.workspace, v.draft.name],
        ["部署实例", d?.instance, v.draft.deployment_name],
        ["服务模型", d?.client.model, v.draft.model],
        ["API 地址", d?.client.base_url, v.draft.base_url],
        ["上下文", d?.context, v.draft.context],
        ["密钥环境变量", d?.client.credential_env, v.draft.env],
        [
          "生成预设",
          JSON.stringify(d?.client.generation || {}),
          JSON.stringify(v.draft.generation),
        ],
      ].filter(([, before, after]) => before !== after);
      if (changes.length)
        pending.append(table(["配置项", "已发布", "待发布"], changes));
      else pending.append(node("p", "接入配置已有变更，发布后应用到此项目。"));
      pending.append(
        button("发布项目配置", async () => {
          if (
            !(await confirm({
              title: "发布项目配置",
              description: "所有个人密钥将使用此版本。目标实例就绪后可以调用。",
            }))
          )
            return;
          await api(path, {
            method: "POST",
            body: JSON.stringify({
              revision: v.revision,
              fingerprint: v.draft_token,
            }),
          });
          await refresh();
        }),
      );
    }
  };
  try {
    await refresh();
  } catch (e) {
    box.textContent = e.message;
  }
}
export function workspaceUsage(root, api, button, workspaces, selected = "") {
  root.replaceChildren();
  const member = field("成员姓名或工号"),
    since = field("开始时间", "datetime-local"),
    until = field("结束时间", "datetime-local"),
    scope = node("select");
  scope.append(new Option("全部 API 项目", ""));
  for (const [id, r] of Object.entries(workspaces))
    scope.append(new Option(r.name, id));
  if (workspaces[selected]) scope.value = selected;
  const grid = node("div");
  grid.className = "form-grid";
  const label = node("label", "API 项目");
  label.append(scope);
  const model = field("模型名称"),
    period = node("select"),
    group = node("select");
  period.setAttribute("aria-label", "统计时段");
  for (const [key, text] of [
    ["7", "近 7 天"],
    ["1", "近 24 小时"],
    ["30", "近 30 天"],
    ["custom", "自定义时间"],
  ])
    period.add(new Option(text, key));
  group.setAttribute("aria-label", "用量分组");
  for (const [key, text] of [
    ["model", "模型"],
    ["workspace", "项目"],
    ["member", "成员"],
    ["key", "API 密钥"],
  ])
    group.add(new Option(text, key));
  const dates = node("div");
  dates.className = "usage-dates";
  dates.hidden = true;
  dates.append(since.wrapper, until.wrapper);
  const filters = node("form");
  filters.className = "usage-filters";
  const range = node("label", "统计时段");
  range.append(period);
  const submit = node("button", "查询");
  submit.type = "submit";
  submit.className = "primary";
  grid.className = "usage-filter-grid";
  const extra = node("details");
  extra.className = "usage-extra";
  const toggle = node("summary", "筛选成员或模型");
  const fields = node("div");
  fields.className = "usage-dates";
  fields.append(member.wrapper, model.wrapper, submit);
  extra.append(toggle, fields);
  // Custom dates keep a submit action even when the optional member filters are closed.
  const applyDates = node("button", "应用时间范围");
  applyDates.type = "submit";
  dates.append(applyDates);
  grid.append(range, label);
  filters.append(grid, dates, extra);
  const out = node("section"),
    error = node("p");
  error.setAttribute("role", "alert");
  let querySequence = 0,
    applied;
  const q = async (before, reuse = false) => {
    const sequence = ++querySequence;
    const params =
      before || (reuse && applied)
        ? new URLSearchParams(applied)
        : new URLSearchParams();
    if (!before && !(reuse && applied)) {
      if (scope.value) params.set("workspace", scope.value);
      if (member.input.value.trim())
        params.set("member", member.input.value.trim());
      if (model.input.value.trim())
        params.set("model", model.input.value.trim());
      if (period.value === "custom") {
        if (!since.input.value || !until.input.value)
          throw Error("请选择开始和结束时间");
        const start = new Date(since.input.value).getTime(),
          end = new Date(until.input.value).getTime();
        if (start > end) throw Error("开始时间须早于结束时间");
        params.set("since", Math.floor(start / 1000));
        params.set("until", Math.floor(end / 1000));
      } else {
        const now = Math.floor(Date.now() / 1000),
          days = Number(period.value);
        params.set("until", now);
        params.set(
          "since",
          days === 1
            ? now - 86399
            : (Math.floor(now / 86400) - days + 1) * 86400,
        );
      }
    }
    params.set("group_by", group.value);
    if (before) params.set("before", before);
    error.textContent = "";
    let v;
    try {
      v = await api("/usage?" + params);
    } catch (e) {
      if (out.isConnected && sequence === querySequence)
        error.textContent = e.message;
      return;
    }
    if (!out.isConnected || sequence !== querySequence) return;
    params.delete("before");
    applied = params;
    const selectedFilters = [params.get("member"), params.get("model")].filter(Boolean);
    toggle.textContent = selectedFilters.length ? "成员或模型 · " + selectedFilters.join(" / ") : "筛选成员或模型";
    const numFmt = new Intl.NumberFormat("zh-CN");
    const fmtNum = (n) => (n == null ? "—" : numFmt.format(n));
    const ratePill = (rate) => {
      const pill = node("span", rate + "%");
      pill.className = "rate-pill";
      pill.dataset.tone = rate >= 98 ? "ok" : rate >= 80 ? "warn" : "danger";
      return pill;
    };
    const httpPill = (code) => {
      const pill = node("span", String(code ?? "—"));
      pill.className = "rate-pill";
      pill.dataset.tone = code >= 200 && code < 300 ? "ok" : code >= 400 ? "danger" : "warn";
      return pill;
    };
    const mutedCell = (text) => {
      const s = node("span", text);
      s.className = "cell-muted";
      return s;
    };
    const shortTimeCell = (unix) => {
      const full = time(unix);
      const compact = full.replace(/^\d{4}\//, "").replace(/:\d{2}$/, "");
      const s = node("span", compact);
      s.className = "cell-muted";
      s.title = full;
      return s;
    };
    const logs = node("details");
    logs.className = "usage-logs";
    logs.open =
      Boolean(before) || Boolean(out.querySelector(".usage-logs")?.open);
    logs.append(
      node("summary", "使用者汇总与请求记录"),
      node("h3", "使用者汇总"),
      table(
        [
          "API 项目",
          "团队",
          "成员",
          "请求",
          "成功率",
          "输入 Token",
          "输出 Token",
          "P95 延迟",
          "最近使用",
        ],
        v.members.map((m) => {
          const rate = m.requests ? Math.round((100 * m.successes) / m.requests) : 0;
          return [
            workspaces[m.workspace]?.name || m.workspace || "—",
            m.team_name || "—",
            m.member_name || m.member || "未识别",
            fmtNum(m.requests),
            ratePill(rate),
            m.input_tokens == null ? mutedCell("—") : fmtNum(m.input_tokens),
            m.output_tokens == null ? mutedCell("—") : fmtNum(m.output_tokens),
            m.p95_ms != null ? m.p95_ms + " ms" : "—",
            shortTimeCell(m.last_seen),
          ];
        }),
        { numericCols: [3, 4, 5, 6, 7, 8], compact: true },
      ),
      node("h3", "请求明细"),
      table(
        [
          "时间",
          "请求 ID",
          "团队",
          "成员 / 密钥",
          "实例 / 模型",
          "版本",
          "接口",
          "状态",
          "原因",
          "耗时",
          "输入 / 输出 Token",
          "首 Token 延迟",
          "生成速度",
        ],
        v.requests.map((r) => [
          mutedCell(time(r.time)),
          r.id,
          r.team_name || "—",
          (r.member_name || r.member || "未识别") +
            " / " +
            (r.key_name || r.key_id || "—"),
          [r.deployment, r.model].filter(Boolean).join(" / "),
          r.revision,
          r.route,
          httpPill(r.status),
          r.reason || "—",
          r.duration_ms + " ms",
          (r.input_tokens ?? "—") + " / " + (r.output_tokens ?? "—"),
          measurement(r.ttft_us == null ? null : r.ttft_us / 1000, "ms"),
          measurement(r.generation_tps, "Token/s"),
        ]),
        { numericCols: [7, 9, 10, 11, 12], compact: true },
      ),
    );
    if (v.requests.length === 100)
      logs.append(button("下一页", () => q(v.requests.at(-1).cursor)));
    out.replaceChildren(
      renderAnalytics(v.analytics, group, workspaces, table),
      logs,
    );
  };
  const search = () =>
    q().catch((e) => {
      error.textContent = e.message;
    });
  filters.onsubmit = (e) => {
    e.preventDefault();
    search();
  };
  period.onchange = () => {
    dates.hidden = period.value !== "custom";
    if (dates.hidden) search();
  };
  scope.onchange = search;
  group.onchange = () =>
    q(null, true).catch((e) => {
      error.textContent = e.message;
    });
  root.append(filters, error, out);
  search();
}
