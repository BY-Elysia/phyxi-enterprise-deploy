'use strict';

export function mountServerMonitor({api, onAction, formatBytes, isActive, isConnected}) {
  const $ = id => document.getElementById(id);
  let monitorData = {samples: [], metadata: {}}, monitorTab = 'metrics';
  let gpuMonitorData = {samples: [], bucket_seconds: 10};
  let currentRequest, loadedRange, snapshot;
  const monitorDialog = $('monitor-chart-dialog');
  let enlargedChart = null;
  let dialogScrubIndex = null;

  for (const tab of document.querySelectorAll('[data-monitor-tab]')) {
    tab.onclick = onAction(async () => {
      monitorTab = tab.dataset.monitorTab;
      document.querySelector('.monitor-toolbar').hidden = monitorTab === 'software';
      for (const item of document.querySelectorAll('[data-monitor-tab]')) {
        const selected = item === tab;
        item.setAttribute('aria-pressed', String(selected));
        $('monitor-' + item.dataset.monitorTab).hidden = !selected;
      }
      if (monitorTab === 'metrics') renderMonitor();
      if (monitorTab === 'gpus') renderGpuMonitor();
      if (monitorTab === 'software') $('monitor-freshness').hidden = true;
      if (isConnected()) await loadMonitor();
    });
  }

  $('monitor-range').onchange = onAction(() => loadMonitor());
  $('monitor-auto').onchange = () => {
    if ($('monitor-auto').checked) loadMonitor(true);
    else renderEnlargedChart();
  };

  async function loadMonitor(incremental = false) {
    if (incremental && currentRequest) return;
    currentRequest?.abort();
    if (monitorTab === 'software') return;
    const request = new AbortController(), options = {signal: request.signal};
    currentRequest = request;
    const gpu = monitorTab === 'gpus', range = Number($('monitor-range').value);
    const key = monitorTab + '-' + range, errorBox = $(gpu ? 'gpu-monitor-error' : 'monitor-error');
    const draw = gpu ? renderGpuMonitor : renderMonitor;
    try {
      if (!snapshot) {
        const latest = await api('/monitor/latest', options);
        if (request.signal.aborted) return;
        snapshot = latest;
        monitorData = {samples: latest.host ? [latest.host] : [], metadata: latest.metadata};
        gpuMonitorData = {samples: latest.gpu ? [latest.gpu] : [], bucket_seconds: 10};
        draw();
      }
      const previous = gpu ? gpuMonitorData : monitorData;
      const after = incremental && loadedRange === key && previous.samples.at(-1)?.unix;
      const path = gpu ? '/monitor/gpus' : '/monitor';
      const data = await api(path + '?seconds=' + range + (after ? '&after=' + after : ''), options);
      if (request.signal.aborted) return;
      if (after) {
        const buckets = new Map(), cutoff = Date.now() / 1000 - range;
        for (const sample of [...previous.samples, ...data.samples]) {
          if (sample.unix >= cutoff) buckets.set(Math.floor(sample.unix / data.bucket_seconds), sample);
        }
        data.samples = [...buckets.values()];
      }
      if (gpu) gpuMonitorData = data;
      else monitorData = data;
      loadedRange = key;
      errorBox.hidden = true;
      draw();
    } catch (error) {
      if (request.signal.aborted) return;
      errorBox.hidden = false;
      errorBox.textContent = '监控读取失败：' + error.message;
      monitorFreshness(null, false, true);
      renderEnlargedChart();
    } finally {
      if (currentRequest === request) currentRequest = null;
    }
  }

  function monitorSvg(tag, attributes = {}) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
    return el;
  }

  function monitorNumber(value, unit) {
    return Number.isFinite(value)
      ? (unit === '%' ? value.toFixed(1) : (value / 1024 ** 2).toFixed(2))
      : '—';
  }

  function formatWithUnit(value, unit) {
    const formatted = monitorNumber(value, unit);
    if (formatted === '—') return formatted;
    return unit === '%' ? formatted + '%' : formatted + ' ' + unit;
  }

  function formatClock(unix, includeSeconds = true) {
    return new Date(unix * 1000).toLocaleTimeString('zh-CN', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      ...(includeSeconds ? {second: '2-digit'} : {}),
    });
  }

  function seriesStats(points, key) {
    let min = Infinity, max = -Infinity, sum = 0, count = 0;
    for (const p of points) {
      const v = p[key];
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      count++;
    }
    return count ? {min, max, avg: sum / count, count} : null;
  }

  function nearestSampleIndex(points, targetUnix) {
    if (!points.length) return -1;
    let low = 0, high = points.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (points[mid].unix < targetUnix) low = mid + 1;
      else high = mid;
    }
    return low > 0 && targetUnix - points[low - 1].unix < points[low].unix - targetUnix
      ? low - 1
      : low;
  }

  function monitorFreshness(latest, stale, failed) {
    const timestamp = latest && formatClock(latest.unix, true);
    const el = $('monitor-freshness');
    el.textContent = failed
      ? '连接失败'
      : timestamp
        ? (stale ? '采样已过期 · ' : '更新于 ') + timestamp
        : '等待首次采样';
    el.dataset.state = failed ? 'error' : !timestamp ? 'pending' : stale ? 'stale' : 'live';
    el.hidden = monitorTab === 'software';
    $('inspect').title = timestamp ? '上次采样 ' + timestamp : '刷新监控与依赖';
  }

  function renderTooltipContent(tooltip, sample, chart, containerEl, clientX) {
    tooltip.replaceChildren();
    const time = document.createElement('span');
    time.className = 'chart-tooltip-time';
    time.textContent = formatClock(sample.unix, true);
    tooltip.append(time);
    const cardStyle = getComputedStyle(containerEl);
    const primaryColor = cardStyle.getPropertyValue('--monitor-series-primary').trim() || '#0972d3';
    const secondaryColor = cardStyle.getPropertyValue('--monitor-series-secondary').trim() || '#7c3aed';
    chart.series.forEach(([key, label], index) => {
      const row = document.createElement('div');
      row.className = 'chart-tooltip-row';
      const left = document.createElement('span');
      left.className = 'chart-tooltip-label';
      const swatch = document.createElement('span');
      swatch.className = 'chart-tooltip-swatch';
      swatch.style.background = index ? secondaryColor : primaryColor;
      left.append(swatch, label);
      const val = document.createElement('span');
      val.className = 'chart-tooltip-value';
      val.textContent = formatWithUnit(sample[key], chart.unit);
      row.append(left, val);
      tooltip.append(row);
    });
    tooltip.hidden = false;
    const hostRect = containerEl.getBoundingClientRect();
    const tipWidth = tooltip.offsetWidth || 168;
    let left = clientX - hostRect.left + 12;
    if (left + tipWidth > hostRect.width - 6) left = clientX - hostRect.left - tipWidth - 12;
    left = Math.max(6, Math.min(hostRect.width - tipWidth - 6, left));
    tooltip.style.left = left + 'px';
  }

  function verticalScale(unit, peakBytes, plotHeight, expanded) {
    let max, ticks;
    if (expanded) {
      max = unit === '%' ? 100 : Math.max(1024 ** 2, peakBytes) * 1.15;
      ticks = Array.from({length: 4}, (_, i) => {
        const value = max * (3 - i) / 3;
        return [value, unit === '%' ? String(Math.round(value)) : (value / 1024 ** 2).toFixed(1)];
      });
    } else if (unit === '%') {
      max = 100;
      const step = plotHeight >= 144 ? 25 : plotHeight >= 58 ? 50 : 100;
      ticks = Array.from({length: 100 / step + 1}, (_, i) => [i * step, i * step + '%']);
    } else {
      const peakMiB = peakBytes / 1024 ** 2 || 1;
      const intervals = Math.max(1, Math.min(4, Math.floor(plotHeight / 36)));
      const target = peakMiB / intervals;
      const magnitude = 10 ** Math.floor(Math.log10(target));
      const step = ([1, 2, 2.5, 5].find(n => n * magnitude >= target) ?? 10) * magnitude;
      const count = Math.ceil(peakMiB / step);
      max = count * step * 1024 ** 2;
      ticks = Array.from({length: count + 1}, (_, i) => [
        i * step * 1024 ** 2,
        String(Number((i * step).toPrecision(6))),
      ]);
    }
    return {max, ticks};
  }

  function drawMonitorChart(svg, chart, expanded = false) {
    const {points: visible, series, unit, start, range, maxGap} = chart;
    const chartWidth = svg.clientWidth || 540;
    const chartHeight = Math.max(64, svg.clientHeight || 160);
    const plotTop = 10;
    const plotBottom = chartHeight - 22;
    const plotHeight = plotBottom - plotTop;
    const left = expanded ? 42 : 46;
    const right = chartWidth - 22;
    const plotWidth = Math.max(1, right - left);
    const xAt = unix => left + (unix - start) / range * plotWidth;
    const yAt = (value, max) => plotBottom - value / max * plotHeight;

    svg.replaceChildren();
    svg.setAttribute('viewBox', `0 0 ${chartWidth} ${chartHeight}`);
    const values = visible.flatMap(s => series.map(([key]) => s[key])).filter(Number.isFinite);
    const peakBytes = Math.max(0, ...values);
    const {max, ticks} = verticalScale(unit, peakBytes, plotHeight, expanded);

    for (const [value, text] of ticks) {
      const y = yAt(value, max);
      svg.append(monitorSvg('line', {x1: left, y1: y, x2: right, y2: y, class: 'monitor-gridline'}));
      const label = monitorSvg('text', {x: left - 8, y: y + 3, 'text-anchor': 'end'});
      label.textContent = text;
      svg.append(label);
    }

    const timeLabel = new Intl.DateTimeFormat('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false});
    function addTime(unix) {
      const label = monitorSvg('text', {x: xAt(unix), y: chartHeight - 4, 'text-anchor': 'middle'});
      label.textContent = timeLabel.format(unix * 1000);
      svg.append(label);
    }
    if (expanded) {
      const intervals = chartWidth < 450 ? 3 : 5;
      for (let i = 0; i <= intervals; i++) addTime(start + range * i / intervals);
    } else {
      const slots = Math.max(2, Math.min(6, Math.floor(plotWidth / 88)));
      const minutes = [10, 15, 30, 60, 120, 180, 240, 360, 720].find(n => n * 60 >= range / slots);
      const step = minutes * 60;
      const midnight = new Date(start * 1000);
      midnight.setHours(0, 0, 0, 0);
      const anchor = midnight.getTime() / 1000;
      const first = anchor + Math.ceil((start - anchor) / step) * step;
      for (let unix = first; unix <= start + range; unix += step) addTime(unix);
    }

    // Subtle area fill for the primary series using <polygon> so <path> elements remain strictly 1-per-series.
    const primaryKey = series[0]?.[0];
    if (primaryKey) {
      let segment = [], previous = null;
      const flushPolygon = () => {
        if (segment.length >= 2) {
          const pts = [
            `${segment[0][0].toFixed(2)},${plotBottom.toFixed(2)}`,
            ...segment.map(([px, py]) => `${px.toFixed(2)},${py.toFixed(2)}`),
            `${segment.at(-1)[0].toFixed(2)},${plotBottom.toFixed(2)}`,
          ].join(' ');
          svg.append(monitorSvg('polygon', {
            points: pts,
            fill: 'var(--monitor-series-primary)',
            opacity: expanded ? '0.11' : '0.09',
          }));
        }
        segment = [];
      };
      for (const sample of visible) {
        const value = sample[primaryKey];
        if (!Number.isFinite(value)) {
          flushPolygon();
          previous = null;
          continue;
        }
        if (previous && sample.unix - previous > maxGap) flushPolygon();
        segment.push([xAt(sample.unix), yAt(value, max)]);
        previous = sample.unix;
      }
      flushPolygon();
    }

    series.forEach(([key], index) => {
      let path = '', previous = null;
      for (const sample of visible) {
        const value = sample[key];
        if (!Number.isFinite(value)) {
          previous = null;
          continue;
        }
        const x = xAt(sample.unix), y = yAt(value, max);
        path += (previous && sample.unix - previous <= maxGap ? 'L' : 'M') + x.toFixed(2) + ',' + y.toFixed(2);
        previous = sample.unix;
      }
      svg.append(monitorSvg('path', {
        d: path,
        fill: 'none',
        stroke: index ? 'var(--monitor-series-secondary)' : 'var(--monitor-series-primary)',
        'stroke-dasharray': index ? '5 3' : 'none',
        'stroke-width': expanded ? 2 : 1.8,
        'stroke-linejoin': 'round',
      }));
      const lastPoint = visible.findLast(sample => Number.isFinite(sample[key]));
      if (lastPoint) {
        svg.append(monitorSvg('circle', {
          cx: xAt(lastPoint.unix),
          cy: yAt(lastPoint[key], max),
          r: expanded ? 2.6 : 2,
          fill: index ? 'var(--monitor-series-secondary)' : 'var(--monitor-series-primary)',
        }));
      }
    });

    if (!values.length) {
      const label = monitorSvg('text', {
        x: (left + right) / 2,
        y: plotTop + plotHeight / 2,
        'text-anchor': 'middle',
        class: 'monitor-empty',
      });
      label.textContent = visible.length ? '该指标暂不可用 / 等待下一次采样' : '此时间范围暂无采样';
      svg.append(label);
    }

    // Crosshair & active highlight overlay (populated only on hover/scrub)
    const overlay = monitorSvg('g', {class: 'monitor-overlay'});
    svg.append(overlay);

    return {
      left,
      right,
      plotTop,
      plotBottom,
      plotWidth,
      max,
      xAt,
      yAt,
      showCursor(sample) {
        overlay.replaceChildren();
        if (!sample) return;
        const cx = xAt(sample.unix);
        overlay.append(monitorSvg('line', {
          x1: cx, y1: plotTop, x2: cx, y2: plotBottom, class: 'monitor-crosshair',
        }));
        series.forEach(([key], index) => {
          const val = sample[key];
          if (!Number.isFinite(val)) return;
          overlay.append(monitorSvg('circle', {
            cx,
            cy: yAt(val, max),
            r: expanded ? 4.5 : 3.5,
            fill: '#ffffff',
            stroke: index ? 'var(--monitor-series-secondary)' : 'var(--monitor-series-primary)',
            'stroke-width': 2,
          }));
        });
      },
      clearCursor() {
        overlay.replaceChildren();
      },
      unixFromClientX(clientX) {
        const rect = svg.getBoundingClientRect();
        if (!rect.width) return start + range;
        const svgX = (clientX - rect.left) / rect.width * chartWidth;
        const ratio = Math.min(1, Math.max(0, (svgX - left) / plotWidth));
        return start + ratio * range;
      },
    };
  }

  function chartPreview(chart, onHover) {
    const wrap = document.createElement('div');
    wrap.className = 'monitor-chart-wrap';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'monitor-chart-trigger';
    trigger.dataset.monitorChart = chart.key;
    trigger.setAttribute('aria-label', '放大 ' + chart.title);
    trigger.setAttribute('aria-haspopup', 'dialog');
    const expand = document.createElement('span');
    expand.className = 'monitor-expand';
    expand.textContent = '⤢';
    expand.setAttribute('aria-hidden', 'true');
    const svg = monitorSvg('svg', {viewBox: '0 0 540 168', class: 'monitor-chart', 'aria-hidden': 'true'});
    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    tooltip.hidden = true;
    tooltip.setAttribute('aria-hidden', 'true');
    trigger.append(svg, expand);
    wrap.append(trigger, tooltip);

    let geometry = null;
    trigger.onclick = () => {
      enlargedChart = chart;
      dialogScrubIndex = null;
      monitorDialog.showModal();
      renderEnlargedChart();
    };
    trigger.onpointermove = e => {
      if (!geometry || !chart.points.length) return;
      const idx = nearestSampleIndex(chart.points, geometry.unixFromClientX(e.clientX));
      const sample = chart.points[idx];
      if (!sample) return;
      geometry.showCursor(sample);
      renderTooltipContent(tooltip, sample, chart, wrap, e.clientX);
      onHover?.(sample);
    };
    trigger.onpointerleave = () => {
      geometry?.clearCursor();
      tooltip.hidden = true;
      onHover?.(null);
    };

    return {
      wrap,
      trigger,
      svg,
      chart,
      setGeometry(g) { geometry = g; },
    };
  }

  function renderChartPreview(preview) {
    const geometry = drawMonitorChart(preview.svg, preview.chart);
    preview.setGeometry(geometry);
    if (monitorDialog.open && enlargedChart?.key === preview.chart.key) {
      enlargedChart = preview.chart;
      renderEnlargedChart();
    }
  }

  let dialogGeometry = null;
  function renderEnlargedChart() {
    if (!monitorDialog.open || !enlargedChart) return;
    const chart = enlargedChart;
    $('monitor-chart-title').textContent = chart.title;
    const status = $(chart.gpu ? 'gpu-monitor-error' : 'monitor-error');
    const extraParts = [
      $('monitor-range').selectedOptions[0].textContent,
      chart.detail,
      !$('monitor-auto').checked ? '已暂停自动刷新' : '',
      !status.hidden ? '读取失败 · 保留上次采样' : chart.stale ? '采样已过期' : '',
    ];
    $('monitor-chart-detail').textContent = extraParts.filter(Boolean).join(' · ');

    const activeSample = dialogScrubIndex != null ? chart.points[dialogScrubIndex] : null;
    const displaySample = activeSample || (chart.stale ? null : chart.latest);
    const values = $('monitor-chart-values');
    values.replaceChildren();
    chart.series.forEach(([key, label], index) => {
      const item = document.createElement('span');
      item.className = index ? 'secondary' : '';
      item.textContent = label + ' ' + formatWithUnit(displaySample?.[key], chart.unit);
      values.append(item);
    });

    const statsBox = $('monitor-chart-stats');
    statsBox.replaceChildren();
    const firstKey = chart.series[0]?.[0];
    const st = firstKey ? seriesStats(chart.points, firstKey) : null;
    if (st) {
      for (const [label, val] of [
        ['均值', formatWithUnit(st.avg, chart.unit)],
        ['峰值', formatWithUnit(st.max, chart.unit)],
        ['最小', formatWithUnit(st.min, chart.unit)],
      ]) {
        const span = document.createElement('span');
        span.textContent = label;
        const strong = document.createElement('strong');
        strong.textContent = val;
        span.append(strong);
        statsBox.append(span);
      }
    }
    if (activeSample) {
      const stamp = document.createElement('span');
      stamp.textContent = '采样时间';
      const strong = document.createElement('strong');
      strong.textContent = formatClock(activeSample.unix, true);
      stamp.append(strong);
      statsBox.prepend(stamp);
    }

    dialogGeometry = drawMonitorChart($('monitor-chart-plot'), chart, true);
    if (activeSample) dialogGeometry.showCursor(activeSample);
  }

  const dialogPlot = $('monitor-chart-plot');
  const dialogTooltip = $('monitor-chart-tooltip');
  dialogPlot.onpointermove = e => {
    if (!dialogGeometry || !enlargedChart?.points.length) return;
    const idx = nearestSampleIndex(enlargedChart.points, dialogGeometry.unixFromClientX(e.clientX));
    if (idx < 0) return;
    dialogScrubIndex = idx;
    const sample = enlargedChart.points[idx];
    dialogGeometry.showCursor(sample);
    renderTooltipContent(dialogTooltip, sample, enlargedChart, dialogPlot.parentElement, e.clientX);
    // Update live readout in dialog meta bar without redrawing whole SVG
    const values = $('monitor-chart-values');
    enlargedChart.series.forEach(([key, label], index) => {
      if (values.children[index]) {
        values.children[index].textContent = label + ' ' + formatWithUnit(sample?.[key], enlargedChart.unit);
      }
    });
  };
  dialogPlot.onpointerleave = () => {
    dialogScrubIndex = null;
    dialogGeometry?.clearCursor();
    dialogTooltip.hidden = true;
    renderEnlargedChart();
  };
  dialogPlot.onkeydown = e => {
    if (!enlargedChart?.points.length) return;
    const len = enlargedChart.points.length;
    const current = dialogScrubIndex ?? len - 1;
    const next = {
      ArrowLeft: Math.max(0, current - 1),
      ArrowRight: Math.min(len - 1, current + 1),
      Home: 0,
      End: len - 1,
    }[e.key];
    if (next == null) return;
    e.preventDefault();
    dialogScrubIndex = next;
    renderEnlargedChart();
  };

  monitorDialog.addEventListener('close', () => {
    if (monitorDialog.open) return;
    const key = enlargedChart?.key;
    enlargedChart = null;
    dialogScrubIndex = null;
    dialogTooltip.hidden = true;
    if (key) document.querySelector('[data-monitor-chart="' + CSS.escape(key) + '"]')?.focus({preventScroll: true});
  });
  new ResizeObserver(renderEnlargedChart).observe(dialogPlot);
  window.addEventListener('hashchange', () => {
    if (!isActive() && monitorDialog.open) monitorDialog.close();
  });

  function gpuSummary(sample) {
    if (!sample?.gpus?.length || Date.now() / 1000 - sample.unix > 45) return null;
    const devices = sample.gpus;
    const used = devices.reduce((sum, g) => sum + g.used_mib, 0);
    const total = devices.reduce((sum, g) => sum + g.total_mib, 0);
    return devices.length + ' 张 GPU · 显存 ' + (used / 1024).toFixed(1) + ' / ' + (total / 1024).toFixed(1) + ' GiB';
  }

  function renderMonitor() {
    const samples = monitorData.samples || [], meta = monitorData.metadata || {}, m = meta.metrics || {};
    const latest = samples.at(-1), now = Date.now() / 1000, stale = latest && now - latest.unix > 45;
    $('monitor-host-name').textContent = meta.scope === 'host' ? '服务器宿主机' : meta.scope === 'container' ? '容器采样环境' : '本地主机';
    $('monitor-host-spec').textContent = [
      meta.platform || '系统待检测',
      m.logical_cpus ? m.logical_cpus + ' 个逻辑核心' : null,
      m.memory ? formatBytes(m.memory.total_bytes) + ' 内存' : null,
      gpuSummary(monitorData.gpu ?? snapshot?.gpu),
    ].filter(Boolean).join(' · ');
    if (monitorTab === 'metrics') monitorFreshness(latest, stale, !$('monitor-error').hidden);

    const range = Number($('monitor-range').value), start = now - range;
    const visible = samples.filter(s => s.unix >= start && s.unix <= now);
    const configs = [
      ['CPU 使用率', '%', [['cpu_percent', 'CPU']], meta.platform === 'macos' ? '最近 1 秒采样窗口' : '相邻采样间隔内平均'],
      ['内存使用率', '%', [['memory_percent', '已使用']], m.memory ? (m.memory.estimated ? '估算 · ' : '') + formatBytes(m.memory.used_bytes) + ' / ' + formatBytes(m.memory.total_bytes) : '内存数据暂不可用'],
      ['磁盘 I/O', 'MiB/s', [['disk_read_bps', '读取'], ['disk_write_bps', '写入']], '全部可见物理磁盘合计'],
      ['网络吞吐', 'MiB/s', [['network_receive_bps', '接收'], ['network_send_bps', '发送']], '全部非回环接口合计'],
    ];

    const root = $('monitor-charts');
    root.replaceChildren();
    for (const [title, unit, series, note] of configs) {
      const card = document.createElement('article');
      card.className = 'monitor-chart-card';
      card.dataset.metric = series[0][0];

      const head = document.createElement('div');
      head.className = 'monitor-card-head';
      const h = document.createElement('h3');
      h.textContent = title + (series[0][0] === 'memory_percent' && m.memory?.estimated ? '（估算）' : '');
      h.title = note;
      h.setAttribute('aria-label', h.textContent + '，' + note);
      head.append(h);

      const stats = seriesStats(visible, series[0][0]);
      if (stats) {
        const statsEl = document.createElement('span');
        statsEl.className = 'monitor-card-stats';
        statsEl.textContent = '峰值 ' + formatWithUnit(stats.max, unit);
        head.append(statsEl);
      }

      const reading = document.createElement('div');
      reading.className = 'monitor-reading';
      const number = document.createElement('strong');
      const liveText = monitorNumber(stale ? null : latest?.[series[0][0]], unit);
      number.textContent = liveText;
      const suffix = document.createElement('span');
      suffix.textContent = unit;
      const stamp = document.createElement('small');
      stamp.textContent = series[0][0] === 'memory_percent' && m.memory
        ? formatBytes(m.memory.used_bytes) + ' / ' + formatBytes(m.memory.total_bytes)
        : '';
      const defaultStamp = stamp.textContent;
      reading.title = series[0][1] + ' · ' + note;
      reading.append(number, suffix, stamp);
      card.append(head, reading);

      const preview = chartPreview({
        key: series[0][0],
        title: h.textContent,
        detail: note,
        points: visible,
        latest,
        stale,
        series,
        unit,
        start,
        range,
        maxGap: Math.max(45, (monitorData.bucket_seconds || 15) * 2),
      }, hovered => {
        if (hovered) {
          number.textContent = monitorNumber(hovered[series[0][0]], unit);
          stamp.textContent = formatClock(hovered.unix, true);
          stamp.classList.add('is-scrubbing');
        } else {
          number.textContent = liveText;
          stamp.textContent = defaultStamp;
          stamp.classList.remove('is-scrubbing');
        }
      });

      root.append(card);
      card.append(preview.wrap);

      if (series.length > 1) {
        const legend = document.createElement('div');
        legend.className = 'monitor-legend';
        series.forEach(([key, label], index) => {
          const item = document.createElement('span');
          item.className = index ? 'secondary' : '';
          const val = monitorNumber(stale ? null : latest?.[key], unit);
          item.textContent = label + ' ' + (val === '—' ? val : val + ' ' + unit);
          item.title = label + ' · ' + val + ' ' + unit;
          legend.append(item);
        });
        card.append(legend);
      }
      renderChartPreview(preview);
    }

    const disk = $('monitor-disk');
    disk.replaceChildren();
    const heading = document.createElement('div');
    const name = document.createElement('h3');
    name.textContent = '磁盘容量';
    heading.title = m.disk_path || '数据目录所在磁盘';
    heading.append(name);
    if (m.disk_path) {
      const pathSmall = document.createElement('small');
      pathSmall.textContent = m.disk_path;
      heading.append(pathSmall);
    }
    disk.append(heading);
    if (m.disk) {
      const usedPercent = m.disk.total_bytes > 0 ? m.disk.used_bytes / m.disk.total_bytes * 100 : 0;
      const meter = document.createElement('div');
      meter.className = 'monitor-disk-meter';
      const meterHead = document.createElement('div');
      meterHead.className = 'monitor-disk-meter-head';
      const label = document.createElement('span');
      label.textContent = formatBytes(m.disk.used_bytes) + ' / ' + formatBytes(m.disk.total_bytes);
      const pct = document.createElement('strong');
      pct.textContent = usedPercent.toFixed(1) + '%';
      meterHead.append(label, pct);
      const progress = document.createElement('progress');
      progress.max = 100;
      progress.value = usedPercent;
      if (usedPercent >= 92) progress.dataset.level = 'danger';
      else if (usedPercent >= 80) progress.dataset.level = 'warn';
      progress.setAttribute('aria-label', '磁盘已用比例');
      meter.append(meterHead, progress);
      const free = document.createElement('span');
      free.textContent = '可用 ' + formatBytes(m.disk.available_bytes);
      disk.append(meter, free);
    } else {
      const empty = document.createElement('span');
      empty.textContent = '磁盘容量暂不可用';
      disk.append(empty);
    }
  }

  function gpuMemoryPercent(gpu) {
    return gpu?.total_mib > 0 && gpu.used_mib >= 0 && gpu.used_mib <= gpu.total_mib
      ? gpu.used_mib / gpu.total_mib * 100
      : null;
  }

  function renderGpuMonitor() {
    const samples = gpuMonitorData.samples, latest = samples.at(-1), now = Date.now() / 1000;
    const stale = latest && now - latest.unix > 45;
    const inventory = samples.findLast(sample => Array.isArray(sample.gpus))?.gpus || [];
    const root = $('host-gpus'), empty = $('gpu-monitor-empty');
    root.replaceChildren();
    empty.hidden = inventory.length > 0;
    empty.textContent = latest ? '暂无 NVIDIA GPU 采样，请检查设备和驱动。' : '等待首次 GPU 采样…';
    monitorFreshness(latest, stale, !$('gpu-monitor-error').hidden);

    const range = Number($('monitor-range').value), start = now - range;
    const visible = samples.filter(sample => sample.unix >= start && sample.unix <= now);
    const series = [['utilization', 'GPU 利用率'], ['memory', '显存占用率']];
    const charts = [];

    for (const device of inventory) {
      const current = !stale && latest?.gpus?.find(gpu => gpu.uuid === device.uuid);
      const card = document.createElement('article');
      card.className = 'monitor-chart-card gpu-monitor-card';
      card.dataset.gpuUuid = device.uuid;

      const title = document.createElement('h3');
      title.textContent = (Number.isInteger(device.index) ? 'GPU ' + device.index + ' · ' : '') + device.name;

      const uuid = document.createElement('small');
      uuid.className = 'gpu-monitor-uuid';
      uuid.textContent = device.uuid;

      // Extra real hardware telemetry pills when reported by nvidia-smi
      const telemetry = [];
      if (Number.isFinite(current?.temperature_c)) {
        telemetry.push([
          '温度 ' + Math.round(current.temperature_c) + '°C',
          current.temperature_c >= 85 ? 'hot' : current.temperature_c >= 75 ? 'warm' : '',
        ]);
      }
      if (Number.isFinite(current?.power_w)) {
        telemetry.push(['功耗 ' + Math.round(current.power_w) + ' W', '']);
      }
      if (Number.isFinite(current?.memory_utilization_percent)) {
        telemetry.push(['显存带宽 ' + Math.round(current.memory_utilization_percent) + '%', '']);
      }
      let pillsEl = null;
      if (telemetry.length) {
        pillsEl = document.createElement('div');
        pillsEl.className = 'gpu-telemetry-pills';
        for (const [text, level] of telemetry) {
          const pill = document.createElement('span');
          pill.className = 'gpu-telemetry-pill';
          if (level) pill.dataset.level = level;
          pill.textContent = text;
          pillsEl.append(pill);
        }
      }

      const legend = document.createElement('div');
      legend.className = 'monitor-legend gpu-monitor-values';
      const utilization = monitorNumber(current?.utilization_percent, '%');
      const memory = monitorNumber(gpuMemoryPercent(current), '%');
      for (const [label, value, secondary] of [
        ['GPU 利用率', utilization === '—' ? utilization : utilization + '%', false],
        ['显存占用', memory === '—' ? memory : `${(current.used_mib / 1024).toFixed(1)} / ${(current.total_mib / 1024).toFixed(1)} GiB · ${memory}%`, true],
      ]) {
        const item = document.createElement('span');
        item.className = secondary ? 'secondary' : '';
        item.append(label + ' ');
        const number = document.createElement('strong');
        number.textContent = value;
        item.append(number);
        legend.append(item);
      }

      const points = visible.map(sample => {
        const gpu = sample.gpus?.find(row => row.uuid === device.uuid);
        return {unix: sample.unix, utilization: gpu?.utilization_percent, memory: gpuMemoryPercent(gpu)};
      });

      const preview = chartPreview({
        key: device.uuid,
        title: title.textContent,
        detail: [
          device.uuid,
          ...telemetry.map(([text]) => text),
        ].join(' · '),
        gpu: true,
        points,
        latest: {utilization: current?.utilization_percent, memory: gpuMemoryPercent(current)},
        stale,
        series,
        unit: '%',
        start,
        range,
        maxGap: Math.max(45, gpuMonitorData.bucket_seconds * 2),
      });

      root.append(card);
      card.append(title, uuid);
      if (pillsEl) card.append(pillsEl);
      card.append(legend, preview.wrap);
      charts.push(preview);
    }
    for (const preview of charts) renderChartPreview(preview);
  }

  let monitorChartSize = '';
  new ResizeObserver(entries => {
    const {width, height} = entries[0].contentRect;
    const size = Math.round(width) + 'x' + Math.round(height);
    if (width > 0 && height > 0 && size !== monitorChartSize) {
      monitorChartSize = size;
      requestAnimationFrame(() => {
        if (isActive() && monitorTab === 'metrics') renderMonitor();
      });
    }
  }).observe($('monitor-charts'));

  let gpuMonitorWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width && width !== gpuMonitorWidth) {
      gpuMonitorWidth = width;
      requestAnimationFrame(() => {
        if (isActive() && monitorTab === 'gpus') renderGpuMonitor();
      });
    }
  }).observe($('host-gpus'));

  const timerInterval = 15000;
  setInterval(() => {
    if (isConnected() && !document.hidden && isActive() && $('monitor-auto').checked) loadMonitor(true);
  }, timerInterval);
  return {load: loadMonitor};
}
