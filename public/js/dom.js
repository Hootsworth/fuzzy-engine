import { renderAiChart, renderAiDiagram } from './aiVisuals.js';

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_DOWNLOAD_DATA_URL_RE = /^data:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'className') {
            node.className = value;
        } else if (key === 'textContent') {
            node.textContent = String(value);
        } else if (key === 'dataset' && typeof value === 'object') {
            for (const [dKey, dVal] of Object.entries(value)) {
                node.dataset[dKey] = String(dVal);
            }
        } else if (key === 'style' && typeof value === 'object') {
            Object.assign(node.style, value);
        } else if (key.startsWith('on') && typeof value === 'function') {
            node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (value === true) {
            node.setAttribute(key, '');
        } else {
            node.setAttribute(key, String(value));
        }
    }

    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
        if (child === null || child === undefined || child === false) continue;
        if (typeof child === 'string' || typeof child === 'number') {
            node.appendChild(document.createTextNode(String(child)));
        } else if (child instanceof Node) {
            node.appendChild(child);
        }
    }
    return node;
}

export function clear(node) {
    if (node) node.replaceChildren();
}

export function isSafeImageDataUrl(url) {
    return typeof url === 'string' && SAFE_IMAGE_DATA_URL_RE.test(url);
}

export function isSafeDownloadDataUrl(url) {
    return typeof url === 'string' && SAFE_DOWNLOAD_DATA_URL_RE.test(url);
}

export function sanitizeColor(color, fallback = '#f2f2f2') {
    if (typeof color === 'string' && HEX_COLOR_RE.test(color.trim())) {
        return color.trim();
    }
    return fallback;
}

export function renderFormattedText(container, text) {
    clear(container);
    const source = String(text ?? '');
    const parts = source.split(/```([\s\S]*?)```/g);
    parts.forEach((part, idx) => {
        if (idx % 2 === 0) {
            if (part) {
                container.appendChild(document.createTextNode(part));
            }
        } else {
            const pre = document.createElement('pre');
            const code = document.createElement('code');
            code.textContent = part.replace(/^\w+\n/, '');
            pre.appendChild(code);
            container.appendChild(pre);
        }
    });
}

function appendInlineMarkdown(parent, line) {
    const tokenRe = /(`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|\*\*\*[^*\n]+\*\*\*|___[^_\n]+___|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|(?<![A-Za-z0-9])_[^_\n]+_(?![A-Za-z0-9]))/g;
    let last = 0;
    let match;
    while ((match = tokenRe.exec(line)) !== null) {
        if (match.index > last) {
            parent.appendChild(document.createTextNode(line.slice(last, match.index)));
        }
        const tok = match[0];
        if (tok.startsWith('`') && tok.endsWith('`')) {
            const code = document.createElement('code');
            code.className = 'md-inline-code';
            code.textContent = tok.slice(1, -1);
            parent.appendChild(code);
        } else if (tok.startsWith('[') && tok.includes('](')) {
            const sep = tok.indexOf('](');
            const label = tok.slice(1, sep);
            const href = tok.slice(sep + 2, -1);
            const a = document.createElement('a');
            a.className = 'md-link';
            a.href = href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = label;
            parent.appendChild(a);
        } else if (
            (tok.startsWith('***') && tok.endsWith('***')) ||
            (tok.startsWith('___') && tok.endsWith('___'))
        ) {
            const strong = document.createElement('strong');
            const em = document.createElement('em');
            em.textContent = tok.slice(3, -3);
            strong.appendChild(em);
            parent.appendChild(strong);
        } else if (
            (tok.startsWith('**') && tok.endsWith('**')) ||
            (tok.startsWith('__') && tok.endsWith('__'))
        ) {
            const strong = document.createElement('strong');
            strong.textContent = tok.slice(2, -2);
            parent.appendChild(strong);
        } else if (tok.startsWith('~~') && tok.endsWith('~~')) {
            const del = document.createElement('del');
            del.textContent = tok.slice(2, -2);
            parent.appendChild(del);
        } else if (
            (tok.startsWith('*') && tok.endsWith('*')) ||
            (tok.startsWith('_') && tok.endsWith('_'))
        ) {
            const em = document.createElement('em');
            em.textContent = tok.slice(1, -1);
            parent.appendChild(em);
        } else {
            parent.appendChild(document.createTextNode(tok));
        }
        last = match.index + tok.length;
    }
    if (last < line.length) {
        parent.appendChild(document.createTextNode(line.slice(last)));
    }
}

function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map((c) => c.trim());
}

function isTableSeparatorLine(line) {
    const trimmed = line.trim();
    if (!trimmed.includes('-')) return false;
    const cells = splitTableRow(trimmed);
    return cells.length >= 1 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableAlignments(line) {
    return splitTableRow(line).map((c) => {
        if (c.startsWith(':') && c.endsWith(':')) return 'center';
        if (c.endsWith(':')) return 'right';
        return 'left';
    });
}

function renderProseSegment(container, prose) {
    const lines = prose.split('\n');
    let activeList = null;
    let activeListOrdered = false;

    const flushList = () => {
        if (activeList) {
            container.appendChild(activeList);
            activeList = null;
        }
    };

    for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx].trimEnd();
        const trimmed = line.trim();

        if (!trimmed) {
            flushList();
            continue;
        }

        // GFM Markdown table: header line followed by | --- | separator line
        if (
            trimmed.includes('|') &&
            idx + 1 < lines.length &&
            isTableSeparatorLine(lines[idx + 1])
        ) {
            flushList();
            const headers = splitTableRow(trimmed);
            const aligns = parseTableAlignments(lines[idx + 1]);
            idx += 1;

            const wrap = document.createElement('div');
            wrap.className = 'md-table-wrap';
            const table = document.createElement('table');
            table.className = 'md-table';

            const thead = document.createElement('thead');
            const headTr = document.createElement('tr');
            headers.forEach((cell, cIdx) => {
                const th = document.createElement('th');
                if (aligns[cIdx] && aligns[cIdx] !== 'left') th.style.textAlign = aligns[cIdx];
                appendInlineMarkdown(th, cell);
                headTr.appendChild(th);
            });
            thead.appendChild(headTr);
            table.appendChild(thead);

            const tbody = document.createElement('tbody');
            while (idx + 1 < lines.length) {
                const nextRaw = lines[idx + 1].trim();
                if (!nextRaw || !nextRaw.includes('|')) break;
                idx += 1;
                const rowCells = splitTableRow(nextRaw);
                const tr = document.createElement('tr');
                const colCount = Math.max(headers.length, rowCells.length);
                for (let c = 0; c < colCount; c++) {
                    const td = document.createElement('td');
                    if (aligns[c] && aligns[c] !== 'left') td.style.textAlign = aligns[c];
                    appendInlineMarkdown(td, rowCells[c] || '');
                    tr.appendChild(td);
                }
                tbody.appendChild(tr);
            }
            table.appendChild(tbody);
            wrap.appendChild(table);
            container.appendChild(wrap);
            continue;
        }

        if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
            flushList();
            const hr = document.createElement('hr');
            hr.className = 'md-hr';
            container.appendChild(hr);
            continue;
        }

        const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
        if (headingMatch) {
            flushList();
            const level = Math.min(4, headingMatch[1].length);
            const h = document.createElement('div');
            h.className = `md-heading md-h${level}`;
            appendInlineMarkdown(h, headingMatch[2]);
            container.appendChild(h);
            continue;
        }

        if (trimmed.startsWith('>')) {
            flushList();
            const quoteLines = [];
            quoteLines.push(trimmed.replace(/^>\s?/, ''));
            while (idx + 1 < lines.length && lines[idx + 1].trim().startsWith('>')) {
                idx += 1;
                quoteLines.push(lines[idx].trim().replace(/^>\s?/, ''));
            }
            const bq = document.createElement('blockquote');
            bq.className = 'md-blockquote';
            quoteLines.forEach((qLine, qIdx) => {
                if (qIdx > 0) bq.appendChild(document.createElement('br'));
                appendInlineMarkdown(bq, qLine);
            });
            container.appendChild(bq);
            continue;
        }

        const ulMatch = line.match(/^\s*[-*•]\s+(.+)$/);
        const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
        if (ulMatch || olMatch) {
            const isOrdered = Boolean(olMatch);
            if (!activeList || activeListOrdered !== isOrdered) {
                flushList();
                activeListOrdered = isOrdered;
                activeList = document.createElement(isOrdered ? 'ol' : 'ul');
                activeList.className = isOrdered ? 'md-list md-ordered-list' : 'md-list';
            }
            const li = document.createElement('li');
            appendInlineMarkdown(li, (ulMatch || olMatch)[1]);
            activeList.appendChild(li);
            continue;
        }

        flushList();
        const p = document.createElement('p');
        p.className = 'md-paragraph';
        appendInlineMarkdown(p, line);
        container.appendChild(p);
    }
    flushList();
}

function buildCodeBlockNode(lang, body) {
    const wrapper = document.createElement('div');
    wrapper.className = 'md-code-block';

    const header = document.createElement('div');
    header.className = 'md-code-header';
    const langSpan = document.createElement('span');
    langSpan.textContent = lang || 'code';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'md-copy-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(body);
            copyBtn.textContent = 'Copied';
            setTimeout(() => {
                copyBtn.textContent = 'Copy';
            }, 1500);
        } catch {
            copyBtn.textContent = 'Copy failed';
        }
    });

    header.appendChild(langSpan);
    header.appendChild(copyBtn);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = body;
    pre.appendChild(code);

    wrapper.appendChild(header);
    wrapper.appendChild(pre);
    return wrapper;
}

export function renderRichMarkdown(container, text) {
    clear(container);
    const source = String(text ?? '');
    const fenceRe = /```([^\n]*)\n([\s\S]*?)```/g;
    let cursor = 0;
    let match;

    while ((match = fenceRe.exec(source)) !== null) {
        if (match.index > cursor) {
            renderProseSegment(container, source.slice(cursor, match.index));
        }

        const lang = (match[1] || 'code').trim().toLowerCase() || 'code';
        const body = match[2] || '';

        if (lang === 'chart' || lang === 'graph') {
            const chartEl = renderAiChart(body);
            if (chartEl) {
                container.appendChild(chartEl);
            } else {
                container.appendChild(buildCodeBlockNode(lang, body));
            }
        } else if (lang === 'diagram' || lang === 'flow' || lang === 'mermaid') {
            const diagramEl = renderAiDiagram(body);
            if (diagramEl) {
                container.appendChild(diagramEl);
            } else {
                container.appendChild(buildCodeBlockNode(lang, body));
            }
        } else {
            container.appendChild(buildCodeBlockNode(lang, body));
        }

        cursor = match.index + match[0].length;
    }

    if (cursor < source.length) {
        const trailing = source.slice(cursor);
        const unclosedMatch = trailing.match(/^([\s\S]*?)```([^\n]*)\n([\s\S]*)$/);
        if (unclosedMatch) {
            if (unclosedMatch[1]) {
                renderProseSegment(container, unclosedMatch[1]);
            }
            const lang = (unclosedMatch[2] || 'code').trim().toLowerCase() || 'code';
            container.appendChild(buildCodeBlockNode(lang, unclosedMatch[3] || ''));
        } else {
            renderProseSegment(container, trailing);
        }
    }
}
