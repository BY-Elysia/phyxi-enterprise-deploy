import { React, EmptyState, SectionHeading, h } from '../core/view.js';

const pageSize = 9;
const brands = ['all', 'Qwen', 'GLM', 'DeepSeek'];
const filters = [
  ['brand', '模型品牌', [['all', '全部品牌'], ['Qwen', 'Qwen'], ['GLM', 'GLM'], ['DeepSeek', 'DeepSeek']]],
  ['modality', '模型能力', [['all', '全部能力'], ['vision', '多模态 · 图像理解'], ['text', '文本生成']]],
  ['size', '参数规模', [['all', '全部规模'], ['small', '小型 · ≤ 8B'], ['medium', '中型 · > 8–32B'], ['large', '大型 · > 32B']]],
];

function sizeBand(parameters) {
  if (parameters <= 8) return 'small';
  if (parameters <= 32) return 'medium';
  return 'large';
}

function hardwareHint(weightBytes) {
  const gib = weightBytes / 1024 ** 3;
  if (!Number.isFinite(gib) || gib <= 0) return '';
  if (gib <= 16) return '单卡 24G 可参考';
  if (gib <= 42) return '单卡 48G / 双卡 24G';
  if (gib <= 72) return '单卡 80G / 96G 参考';
  return '多卡张量并行参考';
}

function ModelCard({ model, recordId, formatBytes, onChoose, onOpen }) {
  const facts = [
    ['参数规模', model.parameters_b + 'B', model.active_parameters_b ? '激活 ' + model.active_parameters_b + 'B' : '稠密模型'],
    ['权重体积', formatBytes(model.weight_bytes), hardwareHint(model.weight_bytes) || '官方文件快照'],
  ];
  return h('article', {
    className: recordId ? 'model-card is-added' : 'model-card',
    'data-preset': model.id,
  },
  h('div', { className: 'model-card-head' },
    h('img', { src: model.logo, alt: model.brand, width: 38, height: 38 }),
    h('div', null,
      h('span', { className: 'model-brand-label' }, model.brand),
      h('h3', { title: model.name }, model.name),
    ),
    recordId && h('span', { className: 'catalog-added-pill' }, '已添加'),
  ),
  h('div', { className: 'model-tags' },
    [
      [model.modality === 'vision' ? '多模态' : '文本生成', model.modality === 'vision' ? 'tag-vision' : ''],
      [model.architecture, ''],
      [model.precision, ''],
    ].map(([text, cls], index) => h('span', { key: index, className: cls || undefined }, text)),
  ),
  h('p', { className: 'model-card-description' }, model.description),
  h('dl', { className: 'model-card-facts' }, facts.map(([title, value, note]) =>
    h('div', { key: title }, h('dt', null, title), h('dd', null, value), h('small', null, note)),
  )),
  h('p', { className: 'model-card-backend', title: model.backend_note },
    '后端参考 · ' + model.backend + ' ' + model.backend_reference),
  h('div', { className: 'model-card-footer' },
    h('a', { href: `https://hf-mirror.com/${model.repo}`, target: '_blank', rel: 'noopener noreferrer', title: '许可：' + model.license }, '镜像站模型卡 ↗'),
    h('button', {
      type: 'button', className: recordId ? 'quiet' : 'model-choose',
      onClick: () => recordId ? onOpen(recordId) : onChoose(model),
    }, recordId ? '查看已添加' : '选择模型'),
  ));
}

export default function Models({ presets, records, formatBytes, onOpen, onChoose, onCustom, onImport }) {
  const [query, setQuery] = React.useState({ search: '', brand: 'all', modality: 'all', size: 'all', sort: 'default' });
  const [limit, setLimit] = React.useState(pageSize);
  const change = (key, value) => {
    setQuery(current => ({ ...current, [key]: value }));
    setLimit(pageSize);
  };
  const resetFilters = () => {
    setQuery({ search: '', brand: 'all', modality: 'all', size: 'all', sort: 'default' });
    setLimit(pageSize);
  };
  const search = query.search.trim().toLowerCase();
  const hasFilters = Boolean(search || query.brand !== 'all' || query.modality !== 'all' || query.size !== 'all');

  const brandCounts = new Map([['all', presets.length]]);
  for (const model of presets) {
    brandCounts.set(model.brand, (brandCounts.get(model.brand) || 0) + 1);
  }

  let entries = presets.filter(model =>
    (query.brand === 'all' || model.brand === query.brand) &&
    (query.modality === 'all' || model.modality === query.modality) &&
    (query.size === 'all' || sizeBand(model.parameters_b) === query.size) &&
    (!search || [model.name, model.brand, model.repo, model.description].join(' ').toLowerCase().includes(search))
  );
  if (query.sort === 'params-asc') entries = [...entries].sort((a, b) => a.parameters_b - b.parameters_b);
  else if (query.sort === 'params-desc') entries = [...entries].sort((a, b) => b.parameters_b - a.parameters_b);
  else if (query.sort === 'size-asc') entries = [...entries].sort((a, b) => a.weight_bytes - b.weight_bytes);

  const recordByRepo = new Map();
  for (const [id, record] of Object.entries(records)) {
    const repo = record.data.source?.repo;
    if (repo && !recordByRepo.has(repo)) recordByRepo.set(repo, id);
  }

  return h(React.Fragment, null,
    h(SectionHeading, { title: '选择适合你的模型', description: '官方来源预设，按需下载到服务器。支持按品牌、能力与显存规模筛选。' },
      h('button', { id: 'model-local', type: 'button', onClick: onImport }, '添加已有权重'),
      h('button', { id: 'model-custom', type: 'button', onClick: onCustom }, '＋ 自定义下载'),
    ),
    h('div', { className: 'catalog-brand-chips', role: 'group', 'aria-label': '快速按品牌筛选' },
      brands.map(brand => h('button', {
        key: brand,
        type: 'button',
        className: 'ops-kpi-pill',
        'aria-pressed': query.brand === brand,
        onClick: () => change('brand', brand),
      }, brand === 'all' ? '全部系列' : brand, h('strong', null, String(brandCounts.get(brand) || 0)))),
    ),
    h('div', { className: 'model-filters' },
      h('label', { className: 'search-field' }, h('span', { className: 'sr-only' }, '搜索模型'),
        h('input', {
          id: 'model-search', type: 'search', placeholder: '搜索模型名称或系列… (按 / 聚焦)',
          value: query.search, onChange: event => change('search', event.target.value),
        }),
      ),
      filters.map(([key, label, options]) => h('label', { key, className: key === 'brand' ? 'sr-only' : undefined },
        h('span', { className: 'sr-only' }, label),
        h('select', {
          id: 'model-' + key, value: query[key], onChange: event => change(key, event.target.value),
        }, options.map(([value, text]) => h('option', { key: value, value }, text))),
      )),
      h('label', null,
        h('span', { className: 'sr-only' }, '排序方式'),
        h('select', {
          id: 'model-sort', 'aria-label': '排序方式', value: query.sort, onChange: event => change('sort', event.target.value),
        },
        h('option', { value: 'default' }, '默认推荐'),
        h('option', { value: 'params-asc' }, '参数量：小 → 大'),
        h('option', { value: 'params-desc' }, '参数量：大 → 小'),
        h('option', { value: 'size-asc' }, '权重体积：小 → 大')),
      ),
      hasFilters && h('button', { type: 'button', className: 'quiet', onClick: resetFilters }, '重置筛选'),
      h('span', { id: 'model-result-count', className: 'hint', role: 'status', 'aria-live': 'polite' },
        entries.length + ' 个模型'),
    ),
    h('div', { id: 'model-cards', className: 'model-card-grid' },
      entries.length ? entries.slice(0, limit).map(model => h(ModelCard, {
        key: model.id, model, recordId: recordByRepo.get(model.repo), formatBytes, onChoose, onOpen,
      })) : h(EmptyState, { title: '没有匹配的模型', description: '调整品牌、能力、规模或搜索关键词。' }),
    ),
    h('div', { className: 'model-more' },
      h('button', {
        id: 'model-show-more', type: 'button', hidden: limit >= entries.length, onClick: () => setLimit(limit + pageSize),
      }, '显示更多模型'),
    ),
    h('p', { className: 'model-catalog-note' },
      'B 为十亿参数；规模按官方标称，MoE 另列激活参数。权重体积来自官方文件快照，显存参考未计入长上下文 KV 缓存。'),
  );
}
