import { clamp } from '../lib/dom.js';

export function lineChart({ values, color = '#58b4f4', labels = [], height = 180, maxValue }) {
  const width = 640, pad = { top: 14, right: 12, bottom: 26, left: 40 };
  const plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
  const max = maxValue || Math.max(...values) * 1.18 || 1;
  const points = values.map((v, i) => ({ x: pad.left + i / Math.max(values.length - 1, 1) * plotW, y: pad.top + plotH - clamp(v / max, 0, 1) * plotH }));
  const path = points.map((p, i) => `${i ? 'L' : 'M'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const area = `${path} L ${pad.left + plotW} ${pad.top + plotH} L ${pad.left} ${pad.top + plotH} Z`;
  const grid = Array.from({ length: 5 }, (_, i) => {
    const y = pad.top + plotH * i / 4;
    return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="rgba(255,255,255,.08)"/><text x="${pad.left - 8}" y="${y + 4}" fill="#8290a0" font-size="10" text-anchor="end">${Math.round(max * (4 - i) / 4)}</text>`;
  }).join('');
  const xLabels = labels.map((label, i) => `<text x="${points[i]?.x || 0}" y="${height - 5}" fill="#8290a0" font-size="10" text-anchor="middle">${label}</text>`).join('');
  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Telemetry history chart"><defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#chart-fill)"/><path d="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>${points.filter((_, i) => i === points.length - 1).map(p => `<circle cx="${p.x}" cy="${p.y}" r="4" fill="${color}" stroke="#fff" stroke-width="2"/>`).join('')}${xLabels}</svg>`;
}

export function barChart({ first, second, labels }) {
  const width = 640, height = 220, l = 42, r = 12, t = 16, b = 28, max = Math.max(...first, ...second) * 1.18;
  const pw = width - l - r, ph = height - t - b, group = pw / labels.length, bw = Math.min(13, group * .28);
  let bars = '';
  labels.forEach((label, i) => {
    const x = l + group * i + group / 2, h1 = first[i] / max * ph, h2 = second[i] / max * ph;
    bars += `<rect x="${x - bw - 1}" y="${t + ph - h1}" width="${bw}" height="${h1}" rx="3" fill="#3996dc"><title>${label} ingest ${first[i]}</title></rect><rect x="${x + 1}" y="${t + ph - h2}" width="${bw}" height="${h2}" rx="3" fill="#e6893e"><title>${label} egress ${second[i]}</title></rect>`;
  });
  const grid = Array.from({ length: 5 }, (_, i) => { const y = t + ph * i / 4; return `<line x1="${l}" y1="${y}" x2="${width - r}" y2="${y}" stroke="rgba(255,255,255,.08)"/><text x="${l - 7}" y="${y + 4}" fill="#8290a0" font-size="10" text-anchor="end">${Math.round(max * (4 - i) / 4)}</text>`; }).join('');
  const xLabels = labels.map((label, i) => i % Math.ceil(labels.length / 8) === 0 ? `<text x="${l + group * i + group / 2}" y="${height - 6}" fill="#8290a0" font-size="10" text-anchor="middle">${label}</text>` : '').join('');
  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Ingest compared with egress">${grid}${bars}${xLabels}</svg>`;
}
