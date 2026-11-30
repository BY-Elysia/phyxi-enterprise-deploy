// Brand logos and crisp product icons (offline-safe, zero external network fetches).
const SVG_NS = 'http://www.w3.org/2000/svg';

// Official brand logos bundled in /brands/*.webp
const BRAND_LOGOS = [
  { match: /qwen/i, src: '/brands/qwen.webp', label: 'Qwen' },
  { match: /\bglm|zai-org|zhipu|chatglm/i, src: '/brands/glm.webp', label: 'GLM' },
  { match: /deepseek/i, src: '/brands/deepseek.webp', label: 'DeepSeek' },
];

// Recognizable vector marks for open model families & inference engines
const VECTOR_MARKS = {
  // vLLM official-style lightning V mark
  vllm: {
    color: '#2563eb',
    bg: '#eff6ff',
    paths: [
      { d: 'M4.5 5.5L10.5 19h2.2L18.5 5.5h-3.1l-3.7 8.8L8.1 5.5H4.5z', fill: '#2563eb', stroke: 'none' },
      { d: 'M15.2 4l-3.4 6.2h2.9l-2 5.3 5.8-7.4h-3l2.2-4.1h-2.5z', fill: '#f59e0b', stroke: 'none' },
    ],
  },
  // SGLang radix/structured graph mark
  sglang: {
    color: '#7c3aed',
    bg: '#f5f3ff',
    paths: [
      { d: 'M12 4v5m0 0-5 4m5-4 5 4M7 13v4m10-4v4', stroke: '#7c3aed', width: 2 },
      { d: 'M12 4m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0', fill: '#7c3aed', stroke: 'none' },
      { d: 'M7 18.5m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0', fill: '#7c3aed', stroke: 'none' },
      { d: 'M17 18.5m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0', fill: '#7c3aed', stroke: 'none' },
    ],
  },
  // LMDeploy turbo/layers mark
  lmdeploy: {
    color: '#0d9488',
    bg: '#f0fdfa',
    paths: [
      { d: 'M12 3 4 7.5 12 12l8-4.5L12 3z', fill: '#0d9488', stroke: 'none' },
      { d: 'M4 12l8 4.5 8-4.5M4 16.5 12 21l8-4.5', stroke: '#0d9488', width: 1.9 },
    ],
  },
  // llama.cpp / CPU chip mark
  llama_cpu: {
    color: '#4f46e5',
    bg: '#eef2ff',
    paths: [
      { d: 'M8 8h8v8H8zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3', stroke: '#4f46e5', width: 1.8 },
    ],
  },
  // HuggingFace / SmolLM open-weights mark
  smollm: {
    color: '#d97706',
    bg: '#fffbeb',
    paths: [
      { d: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', stroke: '#d97706', width: 1.8 },
      { d: 'M8.5 10.2h.01M15.5 10.2h.01', stroke: '#d97706', width: 2.6 },
      { d: 'M8.5 14.2c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2', stroke: '#d97706', width: 1.8 },
    ],
  },
  // Meta / Llama infinity loop mark
  llama: {
    color: '#0284c7',
    bg: '#f0f9ff',
    paths: [
      { d: 'M7.5 15.5c-2 0-3.5-1.6-3.5-3.5s1.5-3.5 3.5-3.5c2.2 0 3.7 2.2 4.5 3.5.8 1.3 2.3 3.5 4.5 3.5 2 0 3.5-1.6 3.5-3.5s-1.5-3.5-3.5-3.5c-2.2 0-3.7 2.2-4.5 3.5-.8 1.3-2.3 3.5-4.5 3.5z', stroke: '#0284c7', width: 1.9 },
    ],
  },
  // Mistral stepped bars mark
  mistral: {
    color: '#ea580c',
    bg: '#fff7ed',
    paths: [
      { d: 'M5 6h3v3H5zM16 6h3v3h-3zM5 9h6v3H5zM13 9h6v3h-6zM5 12h14v3H5zM5 15h3v3H5zM10.5 15h3v3h-3zM16 15h3v3h-3z', fill: '#ea580c', stroke: 'none' },
    ],
  },
  // Gemma / sparkle mark
  gemma: {
    color: '#2563eb',
    bg: '#eff6ff',
    paths: [
      { d: 'M12 3c.6 4.7 4.3 8.4 9 9-4.7.6-8.4 4.3-9 9-.6-4.7-4.3-8.4-9-9 4.7-.6 8.4-4.3 9-9z', fill: '#2563eb', stroke: 'none' },
    ],
  },
  // Docker / container mark
  docker: {
    color: '#0284c7',
    bg: '#f0f9ff',
    paths: [
      { d: 'M4 13h16c-.4 3.5-3 6-7.5 6C7.5 19 4.5 16.8 4 13zM7 10h2.5v2.5H7zM10.5 10H13v2.5h-2.5zM14 10h2.5v2.5H14zM10.5 6.8H13v2.5h-2.5z', stroke: '#0284c7', width: 1.6 },
    ],
  },
  // Gateway / TLS Shield mark
  gateway: {
    color: '#059669',
    bg: '#ecfdf5',
    paths: [
      { d: 'M12 3 5 6v5.5c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3z', stroke: '#059669', width: 1.8 },
      { d: 'M9 12l2 2 4-4', stroke: '#059669', width: 1.9 },
    ],
  },
  // API Project / Key-Code mark
  workspace: {
    color: '#2563eb',
    bg: '#eff6ff',
    paths: [
      { d: 'M8 9l-3 3 3 3M16 9l3 3-3 3M13.5 7l-3 10', stroke: '#2563eb', width: 1.9 },
    ],
  },
  // Generic local model weights cube
  model: {
    color: '#475569',
    bg: '#f1f5f9',
    paths: [
      { d: 'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3zM12 12l8-4.5M12 12v9M12 12 4 7.5', stroke: '#475569', width: 1.7 },
    ],
  },
};

export function detectModelBrand(...hints) {
  const text = hints.filter(Boolean).join(' ');
  for (const item of BRAND_LOGOS) {
    if (item.match.test(text)) return { type: 'image', src: item.src, label: item.label };
  }
  if (/smollm|hugging/i.test(text)) return { type: 'vector', key: 'smollm', ...VECTOR_MARKS.smollm };
  if (/llama|meta-llama/i.test(text)) return { type: 'vector', key: 'llama', ...VECTOR_MARKS.llama };
  if (/mistral|mixtral/i.test(text)) return { type: 'vector', key: 'mistral', ...VECTOR_MARKS.mistral };
  if (/gemma/i.test(text)) return { type: 'vector', key: 'gemma', ...VECTOR_MARKS.gemma };
  return null;
}

export function engineIcon(engine) {
  const key = VECTOR_MARKS[engine] ? engine : 'docker';
  return { type: 'vector', key, ...VECTOR_MARKS[key] };
}

export function resourceIconSpec(kind, record, catalog) {
  const data = record?.data || {};
  if (kind === 'models') {
    return detectModelBrand(data.source?.repo, data.model_name, record?.name) || { type: 'vector', key: 'model', ...VECTOR_MARKS.model };
  }
  if (kind === 'images') {
    return engineIcon(data.engine);
  }
  if (kind === 'runtimes') {
    return engineIcon(data.engine);
  }
  if (kind === 'deployments') {
    const model = catalog?.models?.[data.model];
    const rt = catalog?.runtimes?.[data.runtime]?.data;
    const brand = detectModelBrand(model?.data?.source?.repo, data.model_name, model?.data?.model_name, model?.name, record?.name);
    if (brand) return brand;
    if (rt?.engine) return engineIcon(rt.engine);
    if (data.mode === 'native') return engineIcon('vllm');
    return { type: 'vector', key: 'docker', ...VECTOR_MARKS.docker };
  }
  if (kind === 'gateways') {
    return { type: 'vector', key: 'gateway', ...VECTOR_MARKS.gateway };
  }
  if (kind === 'workspaces') {
    const gw = catalog?.gateways?.[data.gateway];
    const dep = catalog?.deployments?.[data.deployment || gw?.data?.deployment];
    const model = catalog?.models?.[dep?.data?.model];
    const brand = detectModelBrand(model?.data?.source?.repo, dep?.data?.model_name, model?.data?.model_name, model?.name);
    return brand || { type: 'vector', key: 'workspace', ...VECTOR_MARKS.workspace };
  }
  return { type: 'vector', key: 'model', ...VECTOR_MARKS.model };
}

// Create a DOM node for a brand/engine icon spec (used in vanilla DOM modules like app.js)
export function createIconElement(spec, size = 20) {
  if (!spec) return null;
  if (spec.type === 'image') {
    const img = document.createElement('img');
    img.src = spec.src;
    img.alt = '';
    img.width = size;
    img.height = size;
    img.className = 'brand-icon-img';
    img.setAttribute('aria-hidden', 'true');
    return img;
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('brand-icon-svg');
  for (const p of spec.paths || []) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', p.d);
    path.setAttribute('fill', p.fill ?? 'none');
    if (p.stroke !== 'none') {
      path.setAttribute('stroke', p.stroke ?? 'currentColor');
      path.setAttribute('stroke-width', String(p.width ?? 1.8));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
  }
  return svg;
}

// Crisp Lucide-style 15px action icons for buttons
const ACTION_PATHS = {
  play: 'M7 5.5v13l11-6.5-11-6.5z',
  stop: 'M7 7h10v10H7z',
  refresh: 'M20 8a8 8 0 1 0 0 8M20 3v5h-5',
  download: 'M12 4v11m0 0-4-4m4 4 4-4M5 19h14',
  edit: 'M15.5 5.5l3 3L9 18H6v-3l9.5-9.5z',
  terminal: 'M5 7l5 5-5 5M12 17h7',
  check: 'M9 12l2 2 4-4M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  shield: 'M12 3 5 6v5.5c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3z',
  key: 'M15 7a4 4 0 1 0-3.5 5.9L5 19.4V21h2.5v-2H10v-2h1.5l1.6-1.6A4 4 0 0 0 15 7z',
  upload: 'M12 16V5m0 0-4 4m4-4 4 4M5 19h14',
  container: 'M4 13h16c-.4 3.5-3 6-7.5 6C7.5 19 4.5 16.8 4 13zM7 10h2.5v2.5H7zM10.5 10H13v2.5h-2.5zM14 10h2.5v2.5H14z',
  plug: 'M12 22v-5M9 8V2M15 8V2M6 8h12v3a6 6 0 0 1-12 0V8z',
};

export function actionIcon(name) {
  const d = ACTION_PATHS[name];
  if (!d) return null;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('btn-icon');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', name === 'play' || name === 'stop' ? 'currentColor' : 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}
