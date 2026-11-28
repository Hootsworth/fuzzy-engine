import { state, CHANNELS } from './state.js';
import { el, clear } from './dom.js';
import { sendMeshEvent } from './network.js';

function appendMessageElement(historyEl, item) {
    const wrapper = el('div', {
        className: `msg-wrapper ${item.isLocal ? 'sent' : 'received'}`
    }, [
        el('div', { className: 'msg-sender', textContent: item.user || 'Unknown' }),
        el('div', { className: 'msg', textContent: item.msg || '' })
    ]);
    historyEl.appendChild(wrapper);
}

export function renderActiveChannel() {
    const historyEl = document.getElementById('chat-history');
    if (!historyEl) return;
    clear(historyEl);

    historyEl.appendChild(
        el('div', {
            className: 'chat-system-banner',
            textContent: `Local LAN Mesh Active (${state.activeChannel} — Unencrypted Transport)`
        })
    );

    const messages = state.chatChannels.get(state.activeChannel) || [];
    for (const item of messages) {
        appendMessageElement(historyEl, item);
    }
    historyEl.scrollTop = historyEl.scrollHeight;

    const chatInput = document.getElementById('chatInput');
    if (chatInput) {
        chatInput.placeholder = `Broadcast to ${state.activeChannel}...`;
    }

    updateChannelBadges();
}

export function updateChannelBadges() {
    document.querySelectorAll('.group-pill[data-channel]').forEach((btn) => {
        const channel = btn.dataset.channel;
        btn.classList.toggle('active', channel === state.activeChannel);
        const badge = btn.querySelector('.unread-badge');
        if (badge) {
            const count = state.unreadCounts.get(channel) || 0;
            badge.hidden = count === 0;
            badge.textContent = String(count);
        }
    });
}

export function switchChannel(channel) {
    if (!CHANNELS.includes(channel)) return;
    state.activeChannel = channel;
    state.unreadCounts.set(channel, 0);
    renderActiveChannel();
}

export function receiveChatMessage({ user, msg, channel }, isLocal = false) {
    const targetChannel = CHANNELS.includes(channel) ? channel : '#general';
    const list = state.chatChannels.get(targetChannel) || [];
    const entry = {
        user: typeof user === 'string' ? user : 'Unknown',
        msg: typeof msg === 'string' ? msg : '',
        channel: targetChannel,
        isLocal
    };
    list.push(entry);
    state.chatChannels.set(targetChannel, list);

    if (targetChannel === state.activeChannel) {
        const historyEl = document.getElementById('chat-history');
        if (historyEl) {
            appendMessageElement(historyEl, entry);
            historyEl.scrollTop = historyEl.scrollHeight;
        }
    } else if (!isLocal) {
        state.unreadCounts.set(targetChannel, (state.unreadCounts.get(targetChannel) || 0) + 1);
        updateChannelBadges();
    }
}

export function initChat() {
    document.querySelectorAll('.group-pill[data-channel]').forEach((btn) => {
        btn.addEventListener('click', () => {
            switchChannel(btn.dataset.channel);
        });
    });

    const form = document.getElementById('chatForm');
    if (form) {
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const input = document.getElementById('chatInput');
            if (!input) return;
            const text = input.value.trim();
            if (!text) return;

            const payload = {
                user: state.username,
                channel: state.activeChannel,
                msg: text,
                timestamp: new Date().toISOString()
            };

            receiveChatMessage(payload, true);
            sendMeshEvent('chat', payload);
            input.value = '';
        });
    }

    renderActiveChannel();
}
