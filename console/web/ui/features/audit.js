import { React, h } from '../core/view.js';

const resources = {
  deployments: '部署实例', models: '模型权重', runtimes: '推理参数', images: '推理镜像',
  gateways: '网关', workspaces: 'API 项目', config: '服务配置', generation: '生成预设',
  members: '成员密钥', teams: '团队', keys: '密钥', invitations: '邀请', activation: '成员激活',
  certificate: '证书', csr: '证书申请', 'image-sources': '镜像来源', 'download-storage': '下载目录',
};

function describe(action, names, catalog) {
  if (action === 'login') return ['登录控制台', ''];
  if (action === 'logout') return ['退出控制台', ''];
  const [method, path] = action.split(' ');
  const [root, ...parts] = (path || '').replace(/^\/(?:api\/)?/, '').split('/');
  if (root === 'actions') return [names[parts[0]] || (parts[0] === 'cancel' ? '申请取消任务' : parts[0]), ''];
  const [kind, id] = root === 'catalog' ? parts : [root, parts[0]];
  const target = catalog[kind]?.[id]?.name || id || '';
  const verb = { PUT: '保存', PATCH: '修改', DELETE: '删除', POST: '提交' }[method];
  if (!verb) return [action, ''];
  if (root === 'catalog') return [verb + (resources[kind] || kind), target];
  const object = parts.slice(1).reverse().find(key => resources[key]) || root;
  return resources[object] ? [verb + resources[object], target] : [action, ''];
}

export function auditOutcome(code) {
  if (code === 202) return ['accepted', '已提交'];
  if (code === 401 || code === 403) return ['denied', '已拒绝'];
  if (code >= 400) return ['error', '失败'];
  return ['ok', '已完成'];
}

function CopyActionButton({ text }) {
  const [copied, setCopied] = React.useState(false);
  return h('button', {
    type: 'button',
    className: 'quiet copy-btn',
    'data-copied': copied ? 'true' : undefined,
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } catch {
        // Ignore clipboard denial in restricted contexts.
      }
    },
  }, copied ? '已复制' : '复制');
}

const PAGE_SIZE = 25;

export function AuditFeed({ rows, query, result, actionNames, catalog, formatTime }) {
  const [limit, setLimit] = React.useState(PAGE_SIZE);
  React.useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [query, result, rows]);

  const filtered = [];
  for (const row of rows) {
    const [state, label] = auditOutcome(row.status);
    if (result !== 'all' && result !== state) continue;
    const [title, target] = describe(row.action, actionNames, catalog);
    const when = formatTime(row.created);
    if (![title, target, row.action, row.actor, row.source, when, label, row.status, row.job_id]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase())) continue;
    const [day, clock] = when.split(' ');
    filtered.push({ row, day, clock, state, label, title, target });
  }
  if (!filtered.length) return h('p', { className: 'ops-empty' }, rows.length ? '没有匹配的操作' : '暂无管理员操作');

  const visible = filtered.slice(0, limit);
  const groups = new Map();
  for (const item of visible) {
    if (!groups.has(item.day)) groups.set(item.day, []);
    groups.get(item.day).push(item);
  }
  const remaining = filtered.length - visible.length;

  return h(React.Fragment, null,
    [...groups].map(([day, entries]) => h('section', { className: 'audit-day', key: day },
      h('h2', null, day),
      h('ul', null, entries.map(({ row, clock, state, label, title, target }, index) =>
        h('li', { key: row.seq ?? [row.created, row.action, index].join('/') },
          h('time', null, clock),
          h('details', { 'data-state': state },
            h('summary', null,
              h('span', { className: 'audit-entry' },
                h('strong', null, title), target && h('span', { className: 'audit-target' }, target),
                h('small', null, row.actor, row.source && ' · ' + row.source)),
              h('span', { className: 'ops-outcome ' + state }, label)),
            h('div', { className: 'audit-inspect' },
              h('code', null, row.action),
              h(CopyActionButton, { text: row.action }),
              h('span', null, 'HTTP ' + row.status),
              row.job_id && h('a', { href: '#tasks/' + encodeURIComponent(row.job_id) }, '查看对应任务 →')))))))),
    remaining > 0 && h('div', { className: 'audit-more' },
      h('button', {
        type: 'button',
        onClick: () => setLimit(n => n + PAGE_SIZE),
      }, `加载更多（剩余 ${remaining} 条）`),
    ),
  );
}
