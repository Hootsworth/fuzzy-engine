import { state, FEED_CHANNELS } from './state.js';
import { el, clear, isSafeImageDataUrl, isSafeDownloadDataUrl } from './dom.js';
import { createIcon } from './icons.js';
import { sendMeshEvent } from './network.js';

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const AVATAR_COLORS = ['#ff90e8', '#ffc900', '#90e8ff', '#c9ff90'];
const openRepliesSet = new Set();

function avatarColorFor(name) {
    let hash = 0;
    const str = String(name || 'U');
    for (let i = 0; i < str.length; i++) {
        hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function initialsFor(name) {
    const parts = String(name || 'U').trim().split(/\s+/);
    if (parts.length >= 2) {
        return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return String(name || 'U').slice(0, 2).toUpperCase();
}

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

    return el('div', { className: 'attachment-chip' }, [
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

function updateChannelBadges() {
    document.querySelectorAll('.group-pill[data-feed-channel]').forEach((btn) => {
        const ch = btn.dataset.feedChannel;
        btn.classList.toggle('active', ch === state.activeFeedChannel);
        const badge = btn.querySelector('.unread-badge');
        if (badge) {
            const count = state.feedUnreadCounts.get(ch) || 0;
            badge.hidden = count === 0;
            badge.textContent = String(count);
        }
    });

    const targetLabel = document.getElementById('feed-compose-channel');
    if (targetLabel) {
        const postChannel = state.activeFeedChannel === '#all' ? '#general' : state.activeFeedChannel;
        targetLabel.textContent = postChannel;
    }
}

function renderAnnouncementsPulse() {
    const box = document.getElementById('feed-announcements-pulse');
    if (!box) return;
    clear(box);

    const announcements = state.feedPosts
        .filter((p) => p.channel === '#announcements')
        .slice(-3)
        .reverse();

    if (announcements.length === 0) {
        box.appendChild(el('div', { className: 'pulse-empty', textContent: 'No announcements yet.' }));
        return;
    }

    for (const post of announcements) {
        box.appendChild(
            el('div', { className: 'pulse-item' }, [
                el('strong', { textContent: post.user || 'Instructor' }),
                el('span', { textContent: (post.text || 'Attachment shared').slice(0, 90) })
            ])
        );
    }
}

function toggleLike(post) {
    const user = state.username || 'local';
    if (!post.likedBy) post.likedBy = new Set();
    const already = post.likedBy.has(user);
    if (already) {
        post.likedBy.delete(user);
    } else {
        post.likedBy.add(user);
    }
    sendMeshEvent('feed_react', {
        postId: post.id,
        user,
        liked: !already
    });
    renderFeedStream();
}

function submitReply(post, replyText) {
    const clean = replyText.trim();
    if (!clean) return;
    const reply = {
        user: state.username || 'User',
        role: state.role,
        text: clean,
        timestamp: new Date().toISOString()
    };
    if (!Array.isArray(post.replies)) post.replies = [];
    post.replies.push(reply);
    openRepliesSet.add(post.id);

    sendMeshEvent('feed_reply', {
        postId: post.id,
        ...reply
    });
    renderFeedStream();
}

export function renderFeedStream() {
    const stream = document.getElementById('feed-stream');
    if (!stream) return;
    clear(stream);

    const composerName = document.getElementById('feed-composer-name');
    const composerAvatar = document.getElementById('feed-composer-avatar');
    if (composerName) composerName.textContent = state.username || 'You';
    if (composerAvatar) {
        composerAvatar.textContent = initialsFor(state.username || 'Y');
        composerAvatar.style.backgroundColor = avatarColorFor(state.username || 'Y');
    }

    updateChannelBadges();
    renderAnnouncementsPulse();

    const visiblePosts = state.feedPosts.filter((p) =>
        state.activeFeedChannel === '#all' || p.channel === state.activeFeedChannel
    );

    if (visiblePosts.length === 0) {
        stream.appendChild(
            el('article', { className: 'feed-card social-card' }, [
                el('div', { className: 'feed-meta' }, [
                    el('span', { textContent: 'Channel Ready' }),
                    el('span', { textContent: state.activeFeedChannel })
                ]),
                el('div', {
                    className: 'feed-body',
                    textContent: 'Share an update, code note, screenshot, or PDF above — posts, likes, and replies sync across your LAN mesh.'
                })
            ])
        );
        return;
    }

    const ordered = visiblePosts.slice().reverse();
    const currentUser = state.username || 'local';

    for (const post of ordered) {
        const timeLabel = post.timestamp
            ? new Date(post.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : 'now';
        const roleLabel = post.role === 'professor' ? 'Instructor' : 'Student';
        const scopeTag = post.scope === 'personal' ? `Targeted to ${post.recipient}` : post.channel;
        const likeCount = post.likedBy ? post.likedBy.size : 0;
        const isLiked = post.likedBy ? post.likedBy.has(currentUser) : false;
        const replyCount = Array.isArray(post.replies) ? post.replies.length : 0;
        const isRepliesOpen = openRepliesSet.has(post.id) || replyCount > 0;

        const header = el('div', { className: 'social-card-header' }, [
            el('div', { className: 'social-author-row' }, [
                el('div', {
                    className: 'social-avatar',
                    style: { backgroundColor: avatarColorFor(post.user) },
                    textContent: initialsFor(post.user)
                }),
                el('div', {}, [
                    el('div', { className: 'social-author-name' }, [
                        el('strong', { textContent: post.user || 'Unknown' }),
                        el('span', {
                            className: `social-role-pill ${post.role === 'professor' ? 'prof' : ''}`,
                            textContent: roleLabel
                        })
                    ]),
                    el('div', { className: 'social-submeta', textContent: `${scopeTag} · ${timeLabel}` })
                ])
            ]),
            post.verified
                ? el('span', { className: 'verified-pill' }, [createIcon('check', 12), 'Signed'])
                : null
        ]);

        const cardChildren = [header];
        if (typeof post.text === 'string' && post.text.trim()) {
            cardChildren.push(el('div', { className: 'feed-body', textContent: post.text }));
        }
        const attachmentNode = post.attachment ? buildAttachmentNode(post.attachment) : null;
        if (attachmentNode) cardChildren.push(attachmentNode);

        const actions = el('div', { className: 'social-actions' }, [
            el('button', {
                type: 'button',
                className: `social-action-btn ${isLiked ? 'active' : ''}`,
                onClick: () => toggleLike(post)
            }, [
                createIcon('heart', 14),
                el('span', { textContent: likeCount > 0 ? `Like (${likeCount})` : 'Like' })
            ]),
            el('button', {
                type: 'button',
                className: 'social-action-btn',
                onClick: () => {
                    if (openRepliesSet.has(post.id)) openRepliesSet.delete(post.id);
                    else openRepliesSet.add(post.id);
                    renderFeedStream();
                }
            }, [
                createIcon('reply', 14),
                el('span', { textContent: replyCount > 0 ? `Replies (${replyCount})` : 'Reply' })
            ])
        ]);
        cardChildren.push(actions);

        if (isRepliesOpen) {
            const replyInput = el('input', {
                type: 'text',
                className: 'reply-input text-input',
                placeholder: 'Write a reply...'
            });
            const replyForm = el('form', {
                className: 'reply-form',
                onSubmit: (e) => {
                    e.preventDefault();
                    const val = replyInput.value;
                    replyInput.value = '';
                    submitReply(post, val);
                }
            }, [
                replyInput,
                el('button', { type: 'submit', className: 'btn fl-btn-sm', textContent: 'Reply' })
            ]);

            const replyItems = (post.replies || []).map((r) =>
                el('div', { className: 'reply-item' }, [
                    el('div', { className: 'reply-meta' }, [
                        el('strong', { textContent: r.user }),
                        el('span', { textContent: r.role === 'professor' ? 'Instructor' : 'Student' })
                    ]),
                    el('div', { className: 'reply-text', textContent: r.text })
                ])
            );

            cardChildren.push(el('div', { className: 'social-replies' }, [...replyItems, replyForm]));
        }

        stream.appendChild(el('article', { className: 'feed-card social-card' }, cardChildren));
    }
}

export function renderFeedReset() {
    state.feedPosts = [];
    state.feedUnreadCounts = new Map(FEED_CHANNELS.map((c) => [c, 0]));
    openRepliesSet.clear();
    renderFeedStream();
}

export function receiveFeedPost(payload, isLocal = false, verified = false) {
    if (!payload || typeof payload !== 'object') return;

    if (
        payload.scope === 'personal' &&
        payload.recipient &&
        payload.recipient !== state.username &&
        !isLocal &&
        payload.user !== state.username
    ) {
        return;
    }

    const channel = FEED_CHANNELS.includes(payload.channel) ? payload.channel : '#general';
    const postId = payload.id || `post-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (state.feedPosts.some((p) => p.id === postId)) return;

    state.feedPosts.push({
        id: postId,
        user: payload.user || 'Unknown',
        role: payload.role === 'professor' ? 'professor' : 'student',
        channel,
        text: payload.text || '',
        scope: payload.scope || 'broadcast',
        recipient: payload.recipient || null,
        attachment: payload.attachment || null,
        timestamp: payload.timestamp || new Date().toISOString(),
        verified: verified || isLocal,
        likedBy: new Set(),
        replies: []
    });

    if (!isLocal && state.activeFeedChannel !== '#all' && state.activeFeedChannel !== channel) {
        state.feedUnreadCounts.set(channel, (state.feedUnreadCounts.get(channel) || 0) + 1);
    }

    renderFeedStream();
}

export function receiveFeedReaction(payload) {
    if (!payload || !payload.postId || !payload.user) return;
    const post = state.feedPosts.find((p) => p.id === payload.postId);
    if (!post) return;
    if (!post.likedBy) post.likedBy = new Set();
    if (payload.liked) post.likedBy.add(payload.user);
    else post.likedBy.delete(payload.user);
    renderFeedStream();
}

export function receiveFeedReply(payload) {
    if (!payload || !payload.postId || !payload.text) return;
    const post = state.feedPosts.find((p) => p.id === payload.postId);
    if (!post) return;
    if (!Array.isArray(post.replies)) post.replies = [];
    post.replies.push({
        user: payload.user || 'Peer',
        role: payload.role === 'professor' ? 'professor' : 'student',
        text: payload.text,
        timestamp: payload.timestamp || new Date().toISOString()
    });
    renderFeedStream();
}

export function initFeed() {
    document.querySelectorAll('.group-pill[data-feed-channel]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const ch = btn.dataset.feedChannel;
            if (!FEED_CHANNELS.includes(ch)) return;
            state.activeFeedChannel = ch;
            state.feedUnreadCounts.set(ch, 0);
            renderFeedStream();
        });
    });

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
    document.getElementById('feedAttachBtn')?.addEventListener('click', () => {
        fileInput?.click();
    });
    fileInput?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        processSelectedFile(file).catch((err) => showFeedError(err.message));
    });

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
                showFeedError('Write a post or attach a file before sharing.');
                return;
            }
            if (state.feedScope === 'personal' && !recipient) {
                showFeedError('Enter a recipient handle for a targeted post.');
                return;
            }

            const postChannel = state.activeFeedChannel === '#all' ? '#general' : state.activeFeedChannel;
            const payload = {
                id: `post-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                user: state.username,
                role: state.role,
                channel: postChannel,
                text,
                scope: state.feedScope,
                recipient: state.feedScope === 'personal' ? recipient : null,
                attachment: state.feedAttachment,
                timestamp: new Date().toISOString()
            };

            receiveFeedPost(payload, true, true);
            sendMeshEvent('feed', payload);

            if (input) input.value = '';
            if (recipientField) recipientField.value = '';
            if (fileInput) fileInput.value = '';
            const preview = document.getElementById('feedAttachmentPreview');
            if (preview) clear(preview);
            state.feedAttachment = null;
        });
    }

    renderFeedStream();
}
