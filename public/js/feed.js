import { state } from './state.js';
import { el, clear, isSafeImageDataUrl, isSafeDownloadDataUrl } from './dom.js';
import { createIcon } from './icons.js';
import { sendMeshEvent } from './network.js';

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

function showFeedError(msg) {
    const box = document.getElementById('feed-error');
    if (!box) return;
    if (!msg) {
        box.hidden = true;
        box.textContent = '';
    } else {
        box.hidden = false;
        box.textContent = msg;
    }
}

function buildAttachmentNode(attachment) {
    if (!attachment || typeof attachment.name !== 'string') return null;
    const kb = typeof attachment.size === 'number' ? `${(attachment.size / 1024).toFixed(1)} KB` : 'file';
    const label = `${attachment.name} · ${kb}`;

    if (
        typeof attachment.type === 'string' &&
        attachment.type.startsWith('image/') &&
        isSafeImageDataUrl(attachment.dataUrl)
    ) {
        return el('div', { className: 'attachment-preview' }, [
            el('img', {
                src: attachment.dataUrl,
                alt: attachment.name
            })
        ]);
    }

    if (isSafeDownloadDataUrl(attachment.dataUrl)) {
        const iconName = attachment.type === 'application/pdf' ? 'file-text' : 'paperclip';
        return el('a', {
            className: 'attachment-chip attachment-link',
            href: attachment.dataUrl,
            download: attachment.name
        }, [
            createIcon(iconName, 14),
            `${label} (Download)`
        ]);
    }

    return el('div', {
        className: 'attachment-chip'
    }, [
        createIcon('paperclip', 14),
        label
    ]);
}

async function processSelectedFile(file) {
    const preview = document.getElementById('feedAttachmentPreview');
    if (preview) clear(preview);
    state.feedAttachment = null;
    showFeedError('');

    if (!file) return;

    if (file.size > MAX_ATTACHMENT_BYTES) {
        showFeedError(`"${file.name}" exceeds the 5 MB LAN relay cap.`);
        return;
    }

    const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });

    const attachment = {
        name: file.name,
        type: file.type || 'application/octet-stream',
        size: file.size,
        dataUrl
    };
    state.feedAttachment = attachment;

    if (preview) {
        const node = buildAttachmentNode(attachment);
        if (node) preview.appendChild(node);
    }
}

export function renderFeedReset() {
    const stream = document.getElementById('feed-stream');
    if (!stream) return;
    clear(stream);
    stream.appendChild(
        el('article', { className: 'feed-card' }, [
            el('div', { className: 'feed-meta' }, [
                el('span', { textContent: 'System' }),
                el('span', { textContent: 'Ready' })
            ]),
            el('div', {
                className: 'feed-body',
                textContent: 'This lane surfaces feed posts and file airdrops from connected LAN nodes.'
            })
        ])
    );
}

export function receiveFeedPost(payload, isLocal = false) {
    const stream = document.getElementById('feed-stream');
    if (!stream || !payload || typeof payload !== 'object') return;

    if (
        payload.scope === 'personal' &&
        payload.recipient &&
        payload.recipient !== state.username &&
        !isLocal &&
        payload.user !== state.username
    ) {
        return;
    }

    const scopeLabel = payload.scope === 'personal'
        ? `Targeted to ${payload.recipient || 'unknown'}`
        : 'Broadcast';
    const timeLabel = payload.timestamp
        ? new Date(payload.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : 'now';

    const card = el('article', { className: 'feed-card' }, [
        el('div', { className: 'feed-meta' }, [
            el('span', { textContent: payload.user || 'Unknown' }),
            el('span', { textContent: `${scopeLabel} · ${timeLabel}` })
        ])
    ]);

    if (typeof payload.text === 'string' && payload.text.trim()) {
        card.appendChild(el('div', { className: 'feed-body', textContent: payload.text }));
    }

    const attachmentNode = payload.attachment ? buildAttachmentNode(payload.attachment) : null;
    if (attachmentNode) {
        card.appendChild(attachmentNode);
    }

    stream.appendChild(card);
    stream.scrollTop = stream.scrollHeight;
}

export function initFeed() {
    document.querySelectorAll('.scope-chip[data-feed-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const scope = btn.dataset.feedScope;
            state.feedScope = scope;
            document.querySelectorAll('.scope-chip').forEach((elChip) => elChip.classList.remove('active'));
            btn.classList.add('active');
            const recipient = document.getElementById('feedRecipient');
            if (recipient) {
                recipient.style.display = scope === 'personal' ? 'block' : 'none';
                if (scope !== 'personal') recipient.value = '';
            }
        });
    });

    const fileInput = document.getElementById('feedFileInput');
    if (fileInput) {
        fileInput.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            processSelectedFile(file).catch((err) => showFeedError(err.message));
        });
    }

    const dropzone = document.getElementById('feedDropzone');
    if (dropzone) {
        ['dragenter', 'dragover'].forEach((evt) => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                dropzone.classList.add('drag-over');
            });
        });
        ['dragleave', 'drop'].forEach((evt) => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                dropzone.classList.remove('drag-over');
            });
        });
        dropzone.addEventListener('drop', (e) => {
            const file = e.dataTransfer?.files?.[0];
            if (file) {
                processSelectedFile(file).catch((err) => showFeedError(err.message));
            }
        });
    }

    const form = document.getElementById('feedForm');
    if (form) {
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            showFeedError('');
            const input = document.getElementById('feedInput');
            const recipientField = document.getElementById('feedRecipient');
            const text = input ? input.value.trim() : '';
            const recipient = recipientField ? recipientField.value.trim() : '';

            if (!text && !state.feedAttachment) {
                showFeedError('Add a message or attach a file before sending.');
                return;
            }
            if (state.feedScope === 'personal' && !recipient) {
                showFeedError('Enter a recipient handle for a targeted post.');
                return;
            }

            const payload = {
                user: state.username,
                text,
                scope: state.feedScope,
                recipient: state.feedScope === 'personal' ? recipient : null,
                attachment: state.feedAttachment,
                timestamp: new Date().toISOString()
            };

            receiveFeedPost(payload, true);
            sendMeshEvent('feed', payload);

            if (input) input.value = '';
            if (recipientField) recipientField.value = '';
            if (fileInput) fileInput.value = '';
            const preview = document.getElementById('feedAttachmentPreview');
            if (preview) clear(preview);
            state.feedAttachment = null;
        });
    }

    renderFeedReset();
}
