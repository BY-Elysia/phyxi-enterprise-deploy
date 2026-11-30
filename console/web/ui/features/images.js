import { React, SectionHeading, h } from '../core/view.js';
import { engineIcon } from '../icons.js';

const engineHighlights = {
  vllm: ['PagedAttention', 'OpenAI 兼容主力'],
  sglang: ['RadixAttention', '高并发结构化输出'],
  lmdeploy: ['TurboMind', '长上下文与量化优化'],
};

function EngineMark({ engine }) {
  const spec = engineIcon(engine);
  return h('span', {
    className: 'engine-brand-badge',
    style: { background: spec.bg, color: spec.color },
    'aria-hidden': true,
  },
  h('svg', { viewBox: '0 0 24 24', width: 22, height: 22 },
    spec.paths.map((p, i) => h('path', {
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

function EngineCard({ preset, records, onChoose, onOpen }) {
  const [selectedVersion, selectVersion] = React.useState(preset.default_version);
  const [copied, setCopied] = React.useState(false);
  const version = preset.versions.find(item => item.version === selectedVersion);
  const record = Object.entries(records).find(([, item]) =>
    item.data.engine === preset.engine && item.data.reference === version.reference);
  const platforms = version.platforms.map(platform => platform === 'amd64' ? 'x86_64' : platform);
  const tags = engineHighlights[preset.engine] || [];

  const copyRepo = async () => {
    try {
      await navigator.clipboard.writeText(version.reference);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard denial.
    }
  };

  return h('article', {
    className: record ? 'model-card engine-card is-added' : 'model-card engine-card',
    'data-engine': preset.engine,
  },
  h('div', { className: 'engine-card-top' },
    h('div', { className: 'engine-brand-row' },
      h(EngineMark, { engine: preset.engine }),
      h('div', { className: 'engine-wordmark ' + preset.engine }, preset.name),
    ),
    record && h('span', { className: 'catalog-added-pill' }, '已添加'),
  ),
  tags.length > 0 && h('div', { className: 'model-tags engine-tags' },
    tags.map((text, index) => h('span', { key: index }, text)),
  ),
  h('p', { className: 'engine-description' }, preset.description),
  h('div', { className: 'engine-repository-row' },
    h('p', { className: 'engine-repository' }, preset.repository),
    h('button', {
      type: 'button',
      className: 'quiet copy-btn',
      'data-copied': copied ? 'true' : undefined,
      title: '复制所选版本的完整镜像地址',
      onClick: copyRepo,
    }, copied ? '已复制' : '复制地址'),
  ),
  h('label', null, '镜像版本',
    h('select', {
      'aria-label': preset.name + ' 镜像版本',
      value: selectedVersion,
      onChange: event => selectVersion(event.target.value),
    }, preset.versions.map(item => h('option', { key: item.version, value: item.version },
      item.version + (item.version === preset.default_version ? ' · 默认参考' : ''),
    ))),
  ),
  h('div', { className: 'engine-version-meta' },
    h('span', { className: 'engine-arch-pill' }, 'Linux · ' + platforms.join(' / ')),
    h('span', null, '发布于 ' + version.published),
  ),
  h('div', { className: 'model-card-footer' },
    h('a', { href: preset.homepage, target: '_blank', rel: 'noopener noreferrer' }, '官方文档 ↗'),
    h('button', {
      type: 'button', className: record ? 'quiet' : 'model-choose',
      onClick: () => record ? onOpen(record[0]) : onChoose(preset, version),
    }, record ? '查看已添加' : '选择版本'),
  ));
}

export default function Images({ presets, records, onChoose, onOpen, onSettings, onDetect, onCustom }) {
  return h(React.Fragment, null,
    h(SectionHeading, { title: '推理后端镜像' },
      h('button', { id: 'image-market-settings', type: 'button', onClick: onSettings }, '下载来源设置'),
      h('button', { id: 'image-local', type: 'button', onClick: onDetect }, '检测已有镜像'),
      h('button', { id: 'image-custom', type: 'button', onClick: onCustom }, '＋ 自定义镜像'),
    ),
    h('div', { id: 'image-cards', className: 'model-card-grid engine-card-grid' },
      presets.map(preset => h(EngineCard, { key: preset.id, preset, records, onChoose, onOpen })),
    ),
  );
}
