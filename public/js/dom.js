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
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let match;
    while ((match = tokenRe.exec(line)) !== null) {
        if (match.index > last) {
            parent.appendChild(document.createTextNode(line.slice(last, match.index)));
        }
        const tok = match[0];
        if (tok.startsWith('**') && tok.endsWith('**')) {
            const strong = document.createElement('strong');
            strong.textContent = tok.slice(2, -2);
            parent.appendChild(strong);
        } else if (tok.startsWith('`') && tok.endsWith('`')) {
            const code = document.createElement('code');
            code.className = 'md-inline-code';
            code.textContent = tok.slice(1, -1);
            parent.appendChild(code);
        }
        last = match.index + tok.length;
    }
    if (last < line.length) {
        parent.appendChild(document.createTextNode(line.slice(last)));
    }
}

export function renderRichMarkdown(container, text) {
    clear(container);
    const source = String(text ?? '');
    const segments = source.split(/```([^\n]*)\n([\s\S]*?)```/g);

    for (let i = 0; i < segments.length; i += 3) {
        const prose = segments[i] || '';
        if (prose) {
            const lines = prose.split('\n');
            let activeList = null;

            const flushList = () => {
                if (activeList) {
                    container.appendChild(activeList);
                    activeList = null;
                }
            };

            for (const rawLine of lines) {
                const line = rawLine.trimEnd();
                if (!line.trim()) {
                    flushList();
                    continue;
                }
                const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
                if (headingMatch) {
                    flushList();
                    const h = document.createElement('div');
                    h.className = `md-heading md-h${headingMatch[1].length}`;
                    appendInlineMarkdown(h, headingMatch[2]);
                    container.appendChild(h);
                    continue;
                }
                const bulletMatch = line.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
                if (bulletMatch) {
                    if (!activeList) {
                        activeList = document.createElement('ul');
                        activeList.className = 'md-list';
                    }
                    const li = document.createElement('li');
                    appendInlineMarkdown(li, bulletMatch[1]);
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

        if (i + 2 < segments.length) {
            const lang = (segments[i + 1] || 'code').trim() || 'code';
            const body = segments[i + 2] || '';

            const wrapper = document.createElement('div');
            wrapper.className = 'md-code-block';

            const header = document.createElement('div');
            header.className = 'md-code-header';
            const langSpan = document.createElement('span');
            langSpan.textContent = lang;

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
            container.appendChild(wrapper);
        }
    }
}
