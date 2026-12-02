const PALETTE = ['#00d992', '#38bdf8', '#fbbf24', '#f472b6', '#a78bfa', '#2fd6a1'];
const SVG_NS = 'http://www.w3.org/2000/svg';

function parseLooseJson(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    try {
        return JSON.parse(trimmed);
    } catch {
        try {
            const cleaned = trimmed
                .replace(/,\s*([}\]])/g, '$1')
                .replace(/^\s*\/\/.*$/gm, '');
            return JSON.parse(cleaned);
        } catch {
            return null;
        }
    }
}

function normalizeChartSpec(spec) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;

    const rawType = String(spec.type || 'bar').toLowerCase().trim();
    const supported = new Set(['bar', 'line', 'area', 'pie', 'doughnut', 'scatter']);
    const type = supported.has(rawType) ? rawType : 'bar';
    const title = typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim() : `${type.toUpperCase()} Chart`;

    let labels = Array.isArray(spec.labels) ? spec.labels.map((l) => String(l)) : [];
    let datasets = Array.isArray(spec.datasets) ? spec.datasets : [];

    if (datasets.length === 0 && Array.isArray(spec.data)) {
        if (spec.data.length > 0 && typeof spec.data[0] === 'object' && spec.data[0] !== null && !('x' in spec.data[0])) {
            labels = spec.data.map((d, i) => String(d.label ?? d.name ?? d.category ?? `#${i + 1}`));
            datasets = [{
                label: spec.seriesLabel || 'Value',
                data: spec.data.map((d) => Number(d.value ?? d.y ?? d.count ?? 0))
            }];
        } else {
            datasets = [{
                label: spec.seriesLabel || 'Series 1',
                data: spec.data
            }];
        }
    } else if (datasets.length === 0 && spec.values && typeof spec.values === 'object') {
        if (Array.isArray(spec.values)) {
            datasets = [{ label: spec.seriesLabel || 'Value', data: spec.values }];
        } else {
            labels = Object.keys(spec.values);
            datasets = [{ label: spec.seriesLabel || 'Value', data: Object.values(spec.values) }];
        }
    }

    if (datasets.length === 0) return null;

    const cleanDatasets = datasets
        .filter((ds) => ds && Array.isArray(ds.data) && ds.data.length > 0)
        .map((ds, idx) => ({
            label: typeof ds.label === 'string' && ds.label.trim() ? ds.label.trim() : `Series ${idx + 1}`,
            color: typeof ds.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(ds.color.trim())
                ? ds.color.trim()
                : PALETTE[idx % PALETTE.length],
            data: ds.data.map((v) => {
                if (v && typeof v === 'object' && v.x !== undefined && v.y !== undefined) {
                    return { x: Number(v.x) || 0, y: Number(v.y) || 0 };
                }
                const num = Number(v);
                return Number.isFinite(num) ? num : 0;
            })
        }));

    if (cleanDatasets.length === 0) return null;

    const maxLen = Math.max(...cleanDatasets.map((d) => d.data.length));
    if (labels.length === 0 && type !== 'scatter') {
        labels = Array.from({ length: maxLen }, (_, i) => `Item ${i + 1}`);
    }

    return {
        type,
        title,
        xLabel: typeof spec.xLabel === 'string' ? spec.xLabel.trim() : '',
        yLabel: typeof spec.yLabel === 'string' ? spec.yLabel.trim() : '',
        labels,
        datasets: cleanDatasets
    };
}

function formatAxisNum(val) {
    if (!Number.isFinite(val)) return '0';
    if (Math.abs(val) >= 1000) return val.toFixed(0);
    if (Math.abs(val) >= 10) return Number(val.toFixed(1)).toString();
    return Number(val.toFixed(2)).toString();
}

function drawCartesianChart(ctx, W, H, chart) {
    const padLeft = 52;
    const padRight = 22;
    const padTop = 22;
    const padBottom = chart.xLabel ? 52 : 38;
    const plotW = Math.max(80, W - padLeft - padRight);
    const plotH = Math.max(60, H - padTop - padBottom);

    if (chart.type === 'scatter') {
        const allPts = chart.datasets.flatMap((ds, sIdx) =>
            ds.data.map((pt, pIdx) => (
                typeof pt === 'object' ? pt : { x: pIdx + 1, y: pt }
            )).map((pt) => ({ ...pt, color: ds.color, series: sIdx }))
        );
        const xs = allPts.map((p) => p.x);
        const ys = allPts.map((p) => p.y);
        const minX = Math.min(...xs, 0);
        const maxX = Math.max(...xs, minX + 1);
        const minY = Math.min(...ys, 0);
        const maxY = Math.max(...ys, minY + 1);
        const rangeX = Math.max(1e-6, maxX - minX);
        const rangeY = Math.max(1e-6, maxY - minY);

        ctx.strokeStyle = '#3d3a39';
        ctx.lineWidth = 1;
        for (let g = 0; g <= 4; g++) {
            const frac = g / 4;
            const gy = padTop + (1 - frac) * plotH;
            ctx.beginPath();
            ctx.moveTo(padLeft, gy);
            ctx.lineTo(padLeft + plotW, gy);
            ctx.stroke();

            ctx.fillStyle = '#8b949e';
            ctx.font = '11px SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'right';
            ctx.fillText(formatAxisNum(minY + frac * rangeY), padLeft - 8, gy + 4);
        }

        for (let g = 0; g <= 4; g++) {
            const frac = g / 4;
            const gx = padLeft + frac * plotW;
            ctx.fillStyle = '#8b949e';
            ctx.font = '11px SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'center';
            ctx.fillText(formatAxisNum(minX + frac * rangeX), gx, padTop + plotH + 16);
        }

        for (const pt of allPts) {
            const px = padLeft + ((pt.x - minX) / rangeX) * plotW;
            const py = padTop + (1 - (pt.y - minY) / rangeY) * plotH;
            ctx.beginPath();
            ctx.arc(px, py, 4.5, 0, Math.PI * 2);
            ctx.fillStyle = pt.color;
            ctx.fill();
            ctx.strokeStyle = '#101010';
            ctx.lineWidth = 1.2;
            ctx.stroke();
        }
        return;
    }

    const nums = chart.datasets.flatMap((ds) => ds.data.map((v) => (typeof v === 'number' ? v : v.y)));
    let minVal = Math.min(0, ...nums);
    let maxVal = Math.max(...nums, 1);
    if (minVal === maxVal) maxVal = minVal + 1;
    const range = Math.max(1e-6, maxVal - minVal);

    // Grid lines and Y ticks
    ctx.strokeStyle = 'rgba(61, 58, 57, 0.75)';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
        const frac = g / 4;
        const val = minVal + frac * range;
        const gy = padTop + (1 - frac) * plotH;
        ctx.beginPath();
        ctx.moveTo(padLeft, gy);
        ctx.lineTo(padLeft + plotW, gy);
        ctx.stroke();

        ctx.fillStyle = '#8b949e';
        ctx.font = '11px SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(formatAxisNum(val), padLeft - 8, gy + 4);
    }

    const nLabels = Math.max(1, chart.labels.length);
    const stepW = plotW / nLabels;

    // X axis labels
    ctx.fillStyle = '#bdbdbd';
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    const labelStride = nLabels > 10 ? Math.ceil(nLabels / 8) : 1;
    for (let i = 0; i < nLabels; i++) {
        if (i % labelStride !== 0 && i !== nLabels - 1) continue;
        const cx = padLeft + (chart.type === 'bar' ? (i + 0.5) * stepW : (nLabels === 1 ? plotW / 2 : (i / (nLabels - 1)) * plotW));
        const text = chart.labels[i].length > 13 ? `${chart.labels[i].slice(0, 12)}...` : chart.labels[i];
        ctx.fillText(text, cx, padTop + plotH + 17);
    }

    if (chart.xLabel) {
        ctx.fillStyle = '#8b949e';
        ctx.font = '11px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(chart.xLabel, padLeft + plotW / 2, H - 8);
    }

    if (chart.type === 'bar') {
        const nSeries = chart.datasets.length;
        const groupWidth = stepW * 0.72;
        const singleW = Math.max(6, Math.min(34, groupWidth / nSeries - 2));
        const zeroY = padTop + (1 - (0 - minVal) / range) * plotH;

        chart.datasets.forEach((ds, sIdx) => {
            ctx.fillStyle = ds.color;
            for (let i = 0; i < nLabels; i++) {
                const v = typeof ds.data[i] === 'number' ? ds.data[i] : 0;
                const valY = padTop + (1 - (v - minVal) / range) * plotH;
                const barTop = Math.min(valY, zeroY);
                const barH = Math.max(2, Math.abs(zeroY - valY));
                const groupStart = padLeft + i * stepW + (stepW - nSeries * (singleW + 2)) / 2;
                const bx = groupStart + sIdx * (singleW + 2);
                ctx.fillRect(bx, barTop, singleW, barH);
            }
        });
        return;
    }

    // Line / Area chart
    const zeroY = padTop + plotH;
    chart.datasets.forEach((ds) => {
        const pts = [];
        for (let i = 0; i < ds.data.length; i++) {
            const v = typeof ds.data[i] === 'number' ? ds.data[i] : ds.data[i].y;
            const px = padLeft + (nLabels === 1 ? plotW / 2 : (i / (nLabels - 1)) * plotW);
            const py = padTop + (1 - (v - minVal) / range) * plotH;
            pts.push({ x: px, y: py });
        }
        if (pts.length === 0) return;

        if (chart.type === 'area' && pts.length > 1) {
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(pts[0].x, zeroY);
            for (const p of pts) ctx.lineTo(p.x, p.y);
            ctx.lineTo(pts[pts.length - 1].x, zeroY);
            ctx.closePath();
            ctx.globalAlpha = 0.16;
            ctx.fillStyle = ds.color;
            ctx.fill();
            ctx.restore();
        }

        ctx.beginPath();
        ctx.strokeStyle = ds.color;
        ctx.lineWidth = 2.5;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        pts.forEach((p, idx) => {
            if (idx === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();

        ctx.fillStyle = ds.color;
        for (const p of pts) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
            ctx.fill();
        }
    });
}

function drawPieOrDoughnut(ctx, W, H, chart) {
    const ds = chart.datasets[0];
    const values = ds.data.map((v) => Math.max(0, typeof v === 'number' ? v : 0));
    const total = values.reduce((a, b) => a + b, 0);
    if (total <= 0) return;

    const cx = W * 0.34;
    const cy = H * 0.5;
    const radius = Math.min(W * 0.25, H * 0.4);
    let angle = -Math.PI / 2;

    values.forEach((val, idx) => {
        const sliceAngle = (val / total) * Math.PI * 2;
        const color = PALETTE[idx % PALETTE.length];
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, angle, angle + sliceAngle);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#101010';
        ctx.lineWidth = 2;
        ctx.stroke();
        angle += sliceAngle;
    });

    if (chart.type === 'doughnut') {
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.56, 0, Math.PI * 2);
        ctx.fillStyle = '#101010';
        ctx.fill();
    }

    // Side legend inside canvas for crisp PNG exports
    const startX = W * 0.62;
    let ly = 40;
    ctx.font = '12px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    values.slice(0, 7).forEach((val, idx) => {
        const pct = ((val / total) * 100).toFixed(1);
        const label = chart.labels[idx] || `Item ${idx + 1}`;
        ctx.fillStyle = PALETTE[idx % PALETTE.length];
        ctx.fillRect(startX, ly - 10, 10, 10);
        ctx.fillStyle = '#f2f2f2';
        ctx.fillText(`${label} (${pct}%)`, startX + 16, ly - 1);
        ly += 24;
    });
}

export function renderAiChart(rawJson) {
    const parsed = parseLooseJson(rawJson);
    const chart = normalizeChartSpec(parsed);
    if (!chart) return null;

    const card = document.createElement('div');
    card.className = 'ai-visual-card';

    const header = document.createElement('div');
    header.className = 'ai-visual-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ai-visual-title-wrap';
    const titleEl = document.createElement('span');
    titleEl.className = 'ai-visual-title';
    titleEl.textContent = chart.title;
    const badgeEl = document.createElement('span');
    badgeEl.className = 'ai-visual-badge';
    badgeEl.textContent = chart.type.toUpperCase();
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(badgeEl);

    const W = 580;
    const H = 260;
    const canvas = document.createElement('canvas');
    canvas.className = 'ai-visual-canvas';
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1;
    canvas.width = W * dpr;
    canvas.height = H * dpr;

    const ctx = canvas.getContext('2d');
    if (ctx) {
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#101010';
        ctx.fillRect(0, 0, W, H);
        if (chart.type === 'pie' || chart.type === 'doughnut') {
            drawPieOrDoughnut(ctx, W, H, chart);
        } else {
            drawCartesianChart(ctx, W, H, chart);
        }
    }

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'md-copy-btn';
    saveBtn.textContent = 'Save PNG';
    saveBtn.addEventListener('click', () => {
        try {
            const url = canvas.toDataURL('image/png');
            const a = document.createElement('a');
            a.href = url;
            a.download = `${chart.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'chart'}.png`;
            document.body.appendChild(a);
            a.click();
            a.remove();
        } catch {
            // Ignore export failure
        }
    });

    header.appendChild(titleWrap);
    header.appendChild(saveBtn);

    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'ai-visual-canvas-wrap';
    canvasWrap.appendChild(canvas);

    card.appendChild(header);
    card.appendChild(canvasWrap);

    if (chart.type !== 'pie' && chart.type !== 'doughnut') {
        const legend = document.createElement('div');
        legend.className = 'ai-visual-legend';
        for (const ds of chart.datasets) {
            const item = document.createElement('span');
            item.className = 'ai-legend-item';
            const dot = document.createElement('span');
            dot.className = 'ai-legend-dot';
            dot.style.backgroundColor = ds.color;
            const txt = document.createElement('span');
            txt.textContent = ds.label;
            item.appendChild(dot);
            item.appendChild(txt);
            legend.appendChild(item);
        }
        card.appendChild(legend);
    }

    return card;
}

function parseNodeToken(rawToken) {
    const clean = rawToken.trim();
    const match = clean.match(/^([A-Za-z0-9_.-]+)\s*(?:\[(?:"([^"]+)"|([^\]]+))\]|\((?:"([^"]+)"|([^)]+))\)|\{(?:"([^"]+)"|([^}]+))\})?$/);
    if (!match) {
        const id = clean.replace(/[^A-Za-z0-9_.-]/g, '_') || 'node';
        return { id, label: clean || id };
    }
    const id = match[1];
    const label = (match[2] || match[3] || match[4] || match[5] || match[6] || match[7] || id).trim();
    return { id, label };
}

export function renderAiDiagram(source) {
    const lines = String(source || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return null;

    let direction = 'LR';
    const nodes = new Map();
    const edges = [];

    for (const line of lines) {
        const dirMatch = line.match(/^(?:flowchart|graph)\s+(LR|RL|TD|TB)\b/i);
        if (dirMatch) {
            const d = dirMatch[1].toUpperCase();
            direction = (d === 'TD' || d === 'TB') ? 'TD' : 'LR';
            continue;
        }
        if (line.startsWith('%%')) continue;

        const edgeMatch = line.match(/^(.+?)\s*[-=.]+>\s*(?:\|([^|]+)\|\s*)?(.+)$/);
        if (edgeMatch) {
            const from = parseNodeToken(edgeMatch[1]);
            const to = parseNodeToken(edgeMatch[3]);
            const edgeLabel = edgeMatch[2] ? edgeMatch[2].trim() : '';

            if (!nodes.has(from.id)) nodes.set(from.id, { id: from.id, label: from.label });
            else if (from.label !== from.id) nodes.get(from.id).label = from.label;

            if (!nodes.has(to.id)) nodes.set(to.id, { id: to.id, label: to.label });
            else if (to.label !== to.id) nodes.get(to.id).label = to.label;

            edges.push({ from: from.id, to: to.id, label: edgeLabel });
        }
    }

    if (edges.length === 0 || nodes.size === 0) return null;

    // Assign topological layers cleanly
    const inDegree = new Map();
    const outAdj = new Map();
    for (const id of nodes.keys()) {
        inDegree.set(id, 0);
        outAdj.set(id, []);
    }
    for (const e of edges) {
        outAdj.get(e.from).push(e.to);
        inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
    }

    const layer = new Map();
    const queue = [];
    for (const [id, deg] of inDegree.entries()) {
        if (deg === 0) {
            layer.set(id, 0);
            queue.push(id);
        }
    }
    if (queue.length === 0) {
        const first = nodes.keys().next().value;
        layer.set(first, 0);
        queue.push(first);
    }

    const maxLayers = nodes.size + 1;
    while (queue.length > 0) {
        const cur = queue.shift();
        const curLayer = layer.get(cur) || 0;
        for (const nxt of outAdj.get(cur) || []) {
            const prevLayer = layer.get(nxt);
            const candidate = Math.min(curLayer + 1, maxLayers);
            if (prevLayer === undefined || (candidate > prevLayer && prevLayer < maxLayers)) {
                layer.set(nxt, candidate);
                queue.push(nxt);
            }
        }
    }
    for (const id of nodes.keys()) {
        if (!layer.has(id)) layer.set(id, 0);
    }

    const columns = new Map();
    for (const [id, l] of layer.entries()) {
        if (!columns.has(l)) columns.set(l, []);
        columns.get(l).push(nodes.get(id));
    }

    const boxW = 148;
    const boxH = 44;
    const gapMain = direction === 'LR' ? 62 : 48;
    const gapCross = direction === 'LR' ? 24 : 28;
    const sortedLayers = [...columns.keys()].sort((a, b) => a - b);
    const maxPerLayer = Math.max(...sortedLayers.map((l) => columns.get(l).length));

    const pad = 24;
    const svgW = direction === 'LR'
        ? pad * 2 + sortedLayers.length * boxW + Math.max(0, sortedLayers.length - 1) * gapMain
        : pad * 2 + maxPerLayer * boxW + Math.max(0, maxPerLayer - 1) * gapCross;
    const svgH = direction === 'LR'
        ? pad * 2 + maxPerLayer * boxH + Math.max(0, maxPerLayer - 1) * gapCross
        : pad * 2 + sortedLayers.length * boxH + Math.max(0, sortedLayers.length - 1) * gapMain;

    const coords = new Map();
    sortedLayers.forEach((l, li) => {
        const items = columns.get(l);
        items.forEach((node, idx) => {
            if (direction === 'LR') {
                const totalColH = items.length * boxH + Math.max(0, items.length - 1) * gapCross;
                const offsetY = (svgH - totalColH) / 2;
                coords.set(node.id, {
                    x: pad + li * (boxW + gapMain),
                    y: offsetY + idx * (boxH + gapCross)
                });
            } else {
                const totalRowW = items.length * boxW + Math.max(0, items.length - 1) * gapCross;
                const offsetX = (svgW - totalRowW) / 2;
                coords.set(node.id, {
                    x: offsetX + idx * (boxW + gapCross),
                    y: pad + li * (boxH + gapMain)
                });
            }
        });
    });

    const card = document.createElement('div');
    card.className = 'ai-visual-card';

    const header = document.createElement('div');
    header.className = 'ai-visual-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'ai-visual-title-wrap';
    const titleEl = document.createElement('span');
    titleEl.className = 'ai-visual-title';
    titleEl.textContent = 'Architecture / Flow Diagram';
    const badgeEl = document.createElement('span');
    badgeEl.className = 'ai-visual-badge';
    badgeEl.textContent = direction;
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(badgeEl);
    header.appendChild(titleWrap);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'ai-diagram-svg');
    svg.setAttribute('viewBox', `0 0 ${svgW} ${svgH}`);

    const defs = document.createElementNS(SVG_NS, 'defs');
    const marker = document.createElementNS(SVG_NS, 'marker');
    marker.setAttribute('id', 'va-arrow');
    marker.setAttribute('markerWidth', '8');
    marker.setAttribute('markerHeight', '8');
    marker.setAttribute('refX', '7');
    marker.setAttribute('refY', '4');
    marker.setAttribute('orient', 'auto');
    const arrowPath = document.createElementNS(SVG_NS, 'path');
    arrowPath.setAttribute('d', 'M 0 1 L 7 4 L 0 7 Z');
    arrowPath.setAttribute('fill', '#00d992');
    marker.appendChild(arrowPath);
    defs.appendChild(marker);
    svg.appendChild(defs);

    // Edges
    for (const e of edges) {
        const a = coords.get(e.from);
        const b = coords.get(e.to);
        if (!a || !b) continue;

        const x1 = direction === 'LR' ? a.x + boxW : a.x + boxW / 2;
        const y1 = direction === 'LR' ? a.y + boxH / 2 : a.y + boxH;
        const x2 = direction === 'LR' ? b.x - 2 : b.x + boxW / 2;
        const y2 = direction === 'LR' ? b.y + boxH / 2 : b.y - 2;

        const line = document.createElementNS(SVG_NS, 'path');
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const d = direction === 'LR'
            ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
            : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
        line.setAttribute('d', d);
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', '#3d3a39');
        line.setAttribute('stroke-width', '1.8');
        line.setAttribute('marker-end', 'url(#va-arrow)');
        svg.appendChild(line);

        if (e.label) {
            const lbl = document.createElementNS(SVG_NS, 'text');
            lbl.setAttribute('x', String(mx));
            lbl.setAttribute('y', String(my - 5));
            lbl.setAttribute('text-anchor', 'middle');
            lbl.setAttribute('fill', '#00d992');
            lbl.setAttribute('font-size', '10');
            lbl.setAttribute('font-family', 'Inter, system-ui, sans-serif');
            lbl.textContent = e.label.length > 20 ? `${e.label.slice(0, 19)}...` : e.label;
            svg.appendChild(lbl);
        }
    }

    // Nodes
    for (const node of nodes.values()) {
        const pos = coords.get(node.id);
        if (!pos) continue;
        const isTerminal = (inDegree.get(node.id) === 0) || (outAdj.get(node.id).length === 0);

        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(pos.x));
        rect.setAttribute('y', String(pos.y));
        rect.setAttribute('width', String(boxW));
        rect.setAttribute('height', String(boxH));
        rect.setAttribute('rx', '6');
        rect.setAttribute('fill', '#1a1a1a');
        rect.setAttribute('stroke', isTerminal ? '#00d992' : '#3d3a39');
        rect.setAttribute('stroke-width', isTerminal ? '1.4' : '1');
        svg.appendChild(rect);

        const txt = document.createElementNS(SVG_NS, 'text');
        txt.setAttribute('x', String(pos.x + boxW / 2));
        txt.setAttribute('y', String(pos.y + boxH / 2 + 4));
        txt.setAttribute('text-anchor', 'middle');
        txt.setAttribute('fill', '#f2f2f2');
        txt.setAttribute('font-size', '12');
        txt.setAttribute('font-weight', '600');
        txt.setAttribute('font-family', 'Inter, system-ui, sans-serif');
        txt.textContent = node.label.length > 20 ? `${node.label.slice(0, 19)}...` : node.label;
        svg.appendChild(txt);
    }

    const wrap = document.createElement('div');
    wrap.className = 'ai-visual-canvas-wrap';
    wrap.appendChild(svg);

    card.appendChild(header);
    card.appendChild(wrap);
    return card;
}
