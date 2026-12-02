import { state } from './state.js';
import { el, clear } from './dom.js';

let reconnectDelayMs = 1000;
let reconnectTimer = null;

async function resolveSessionToken() {
    if (window.location.hash && window.location.hash.includes('token=')) {
        const params = new URLSearchParams(window.location.hash.slice(1));
        const hashToken = params.get('token');
        if (hashToken) {
            state.sessionToken = hashToken;
            window.history.replaceState(null, '', window.location.pathname + window.location.search);
            return hashToken;
        }
    }

    if (state.sessionToken) return state.sessionToken;

    const res = await fetch('/api/local-token');
    if (!res.ok) {
        throw new Error(`Failed to fetch local session token (${res.status})`);
    }
    const data = await res.json();
    state.sessionToken = data.token;
    return state.sessionToken;
}

export function sendLocal(msg) {
    if (state.localSocket && state.localSocket.readyState === WebSocket.OPEN) {
        state.localSocket.send(JSON.stringify(msg));
        return true;
    }
    return false;
}

export function sendMeshEvent(eventType, payload) {
    return sendLocal({
        type: 'SEND_MSG',
        eventType,
        payload
    });
}

export async function connectLocalBackend(onMessage) {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }

    try {
        const token = await resolveSessionToken();
        const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${wsProtocol}//${window.location.host}/local-api?token=${encodeURIComponent(token)}`;

        const ws = new WebSocket(wsUrl);
        state.localSocket = ws;

        ws.onopen = () => {
            reconnectDelayMs = 1000;
        };

        ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                onMessage(data);
            } catch (err) {
                console.error('Error parsing backend message:', err);
            }
        };

        ws.onclose = () => {
            if (state.localSocket === ws) {
                state.localSocket = null;
            }
            reconnectTimer = setTimeout(() => {
                connectLocalBackend(onMessage);
            }, reconnectDelayMs);
            reconnectDelayMs = Math.min(reconnectDelayMs * 1.5, 5000);
        };
    } catch (err) {
        console.error('Local backend connection failed:', err);
        reconnectTimer = setTimeout(() => {
            connectLocalBackend(onMessage);
        }, reconnectDelayMs);
        reconnectDelayMs = Math.min(reconnectDelayMs * 1.5, 5000);
    }
}

export function renderDiscoveredLans(onJoinLan) {
    const container = document.getElementById('discovered-lans-list');
    if (!container) return;
    clear(container);

    if (!Array.isArray(state.discoveredLans) || state.discoveredLans.length === 0) {
        container.appendChild(
            el('div', { className: 'scan-loader' }, [
                el('div', { className: 'scan-spinner' }),
                el('span', { className: 'scan-label', textContent: 'Scanning LAN for Servers...' })
            ])
        );
        return;
    }

    for (const lan of state.discoveredLans) {
        const joinBtn = el('button', {
            type: 'button',
            className: 'lan-join-btn hover-target',
            textContent: 'Join',
            onClick: () => onJoinLan(lan.ip, lan.port)
        });

        const card = el('div', { className: 'lan-item-card hover-target' }, [
            el('div', { className: 'lan-item-info' }, [
                el('span', { className: 'lan-item-name', textContent: lan.name }),
                el('span', { className: 'lan-item-addr', textContent: `${lan.ip}:${lan.port}` })
            ]),
            joinBtn
        ]);

        container.appendChild(card);
    }
}

export function updateNodeStatus(status) {
    state.nodeStatus = status;

    let netLabel = 'Mesh: Offline';
    if (status.status === 'hosting') {
        netLabel = `Hosting: ${status.lanName}`;
    } else if (status.status === 'connected') {
        netLabel = 'Mesh: Connected';
    }

    const netEl = document.getElementById('display-net');
    if (netEl) netEl.textContent = netLabel;

    const detailsEl = document.getElementById('display-net-details');
    if (detailsEl) {
        const keyTag = status.fingerprint ? ` | Key: ${status.fingerprint.slice(0, 8)}` : '';
        detailsEl.textContent = `Nodes: ${status.peerCount} | IP: ${status.localIp}:${status.localPort}${keyTag}`;
    }

    const settingsNodeSummary = document.getElementById('settings-node-summary');
    if (settingsNodeSummary) {
        const fp = status.fingerprint ? status.fingerprint.slice(0, 12) : 'none';
        settingsNodeSummary.textContent = `${netLabel} | Peers: ${status.peerCount} | IP: ${status.localIp}:${status.localPort} | Key: ${fp}`;
    }
}
