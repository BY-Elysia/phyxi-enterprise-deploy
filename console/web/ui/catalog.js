import { React, EmptyState, h } from './core/view.js';

function renderBrandIcon(brandIcon, fallbackPath) {
  if (brandIcon?.type === 'image') {
    return h('span', { className: 'resource-icon is-brand', 'aria-hidden': true },
      h('img', { src: brandIcon.src, alt: '', width: 26, height: 26, className: 'brand-icon-img' }),
    );
  }
  if (brandIcon?.type === 'vector') {
    return h('span', {
      className: 'resource-icon is-vector',
      style: { background: brandIcon.bg, color: brandIcon.color, borderColor: 'transparent' },
      'aria-hidden': true,
    },
    h('svg', { viewBox: '0 0 24 24' },
      brandIcon.paths.map((p, i) => h('path', {
        key: i,
        d: p.d,
        fill: p.fill ?? 'none',
        stroke: p.stroke === 'none' ? 'none' : (p.stroke ?? 'currentColor'),
        strokeWidth: p.stroke === 'none' ? undefined : (p.width ?? 1.8),
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      })),
    ));
  }
  return h('span', { className: 'resource-icon', 'aria-hidden': true },
    h('svg', { viewBox: '0 0 24 24' }, h('path', { d: fallbackPath })),
  );
}

function ResourceCard({ id, record, kind, label, icon, brandIcon, facts, state, onOpen, onEdit }) {
  const gateway = kind === 'gateways';
  return h('article', {
    className: 'resource-card',
    'data-kind': kind,
    'data-state': state?.value || undefined,
    'data-gateway-id': gateway ? id : undefined,
  },
  h('div', { className: 'resource-head' },
    h('div', { className: 'resource-identity' },
      renderBrandIcon(brandIcon, icon),
      h('div', null,
        h('h2', null, h('button', { type: 'button', className: 'link-button record-name', onClick: onOpen }, record.name)),
        h('p', { className: 'resource-caption' }, label + ' · 配置 r' + record.revision),
      ),
    ),
    h('div', { className: 'resource-actions' },
      state && h('span', {
        className: 'deployment-state resource-state', 'data-id': id, 'data-state': state.value,
      }, state.label),
      gateway && h('div', { className: 'gateway-list-state' },
        h('span', { className: 'resource-state', 'data-state': 'pending' }, '检查状态中…'),
      ),
      h('button', { type: 'button', className: 'quiet', onClick: onEdit }, '编辑配置'),
      h('button', { type: 'button', className: 'resource-open', onClick: onOpen },
        kind === 'deployments' ? '查看部署' : '查看详情'),
    ),
  ),
  h('dl', { className: 'resource-facts', style: { '--fact-count': facts.length } },
    facts.map(([factLabel, value]) => {
      const text = value == null || value === '' ? '未设置' : String(value);
      return h('div', { key: factLabel }, h('dt', null, factLabel), h('dd', { title: text }, text));
    }),
  ));
}

export function Catalog({ kind, label, icon, entries, filterActive, onOpen, onEdit, onCommit }) {
  React.useEffect(() => {
    if (kind === 'gateways') onCommit();
  }, [kind, entries, onCommit]);

  if (!entries.length) {
    return h(EmptyState, {
      title: filterActive ? '没有匹配的配置' : (kind === 'workspaces' ? '尚未创建 ' : '尚未创建') + label,
      description: filterActive ? '尝试其他名称或清空搜索条件。' : kind === 'workspaces' ? '创建项目后即可创建团队。' : '新建' + label + '，开始配置。',
    });
  }
  return entries.map(({ id, record, facts, state, brandIcon }) => h(ResourceCard, {
    key: kind + '/' + id, id, record, kind, label, icon, brandIcon, facts, state,
    onOpen: () => onOpen(id), onEdit: () => onEdit(id),
  }));
}
