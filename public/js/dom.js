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

export function sanitizeColor(color, fallback = '#1a1a1a') {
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
