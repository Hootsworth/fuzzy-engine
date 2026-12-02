const crypto = require('crypto');
const WebSocket = require('ws');
const { DEFAULT_MESH_TTL, isValidIpv4 } = require('./config');
const { createNodeIdentity, verifySignature } = require('./crypto');

const RELIABLE_SEEN_LIMIT = 2000;
const EPHEMERAL_SEEN_LIMIT = 1000;
const MAX_PEX_PEERS = 64;

function addBoundedSeen(set, limit, id) {
    set.add(id);
    if (set.size > limit) {
        const oldest = set.values().next().value;
        set.delete(oldest);
    }
}

function normalizeRemoteIp(remoteAddress) {
    if (typeof remoteAddress !== 'string') return '';
    if (remoteAddress.startsWith('::ffff:')) {
        return remoteAddress.slice(7);
    }
    if (remoteAddress === '::1') {
        return '127.0.0.1';
    }
    return remoteAddress;
}

function createMeshManager({ getLocalInfo, onPeerMessage, onStatusChanged, onPeerConnected }) {
    const peers = new Map(); // key (ip:port) -> { socket, ip, port, direction, status }
    const seenReliable = new Set();
    const seenEphemeral = new Set();
    const identity = createNodeIdentity();
    const nodeId = crypto.randomBytes(6).toString('hex');
    let seq = 0;
    let rejectedTamperedCount = 0;

    function notifyStatusChanged() {
        if (typeof onStatusChanged === 'function') {
            onStatusChanged();
        }
    }

    function safeDeletePeer(peerKey, ws) {
        if (!peerKey) return;
        const current = peers.get(peerKey);
        if (current && current.socket === ws) {
            peers.delete(peerKey);
            notifyStatusChanged();
        }
    }

    function sendPex(ws) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const peerList = [];
        for (const peer of peers.values()) {
            if (peer.status === 'connected') {
                peerList.push({ ip: peer.ip, port: peer.port });
            }
        }
        ws.send(JSON.stringify({
            type: 'pex',
            peers: peerList
        }));
    }

    function relayMessage(msg, excludeKey) {
        const serialized = JSON.stringify(msg);
        for (const [key, peer] of peers.entries()) {
            if (
                peer.status === 'connected' &&
                key !== excludeKey &&
                peer.socket &&
                peer.socket.readyState === WebSocket.OPEN
            ) {
                peer.socket.send(serialized);
            }
        }
    }

    function handlePex(peerList) {
        if (!Array.isArray(peerList)) return;
        const local = getLocalInfo();
        const capped = peerList.slice(0, MAX_PEX_PEERS);

        for (const peer of capped) {
            if (!peer || !isValidIpv4(peer.ip)) continue;
            const port = Number(peer.port);
            if (!Number.isInteger(port) || port < 1 || port > 65535) continue;

            const key = `${peer.ip}:${port}`;
            if (!peers.has(key) && !(peer.ip === local.ip && port === local.port)) {
                connectToPeer(peer.ip, port);
            }
        }
    }

    function handlePeerMessage(data, peerKey) {
        if (!data || typeof data !== 'object') return;

        if (data.type === 'pex') {
            handlePex(data.peers);
            return;
        }

        if (data.type === 'mesh-broadcast') {
            if (typeof data.msgId !== 'string' || !data.msgId) return;
            if (typeof data.eventType !== 'string' || !data.eventType) return;

            const signedBody = {
                msgId: data.msgId,
                sender: data.sender,
                eventType: data.eventType,
                payload: data.payload
            };

            if (!verifySignature(signedBody, data.signature, data.senderPubKey)) {
                rejectedTamperedCount += 1;
                console.warn(`[P2P] Rejected tampered/unsigned message (${data.eventType}) from ${peerKey}`);
                notifyStatusChanged();
                return;
            }

            const isCursor = data.eventType === 'cursor';
            const seenSet = isCursor ? seenEphemeral : seenReliable;
            const seenLimit = isCursor ? EPHEMERAL_SEEN_LIMIT : RELIABLE_SEEN_LIMIT;

            if (seenSet.has(data.msgId)) {
                return;
            }
            addBoundedSeen(seenSet, seenLimit, data.msgId);

            if (typeof onPeerMessage === 'function') {
                onPeerMessage({
                    eventType: data.eventType,
                    payload: data.payload,
                    sender: data.sender,
                    verified: true,
                    senderFingerprint: data.senderFingerprint || ''
                });
            }

            const currentTtl = Number.isInteger(data.ttl) ? data.ttl : DEFAULT_MESH_TTL;
            const nextTtl = currentTtl - 1;
            if (nextTtl > 0) {
                relayMessage({ ...data, ttl: nextTtl }, peerKey);
            }
        }
    }

    function handleIncomingConnection(ws, req) {
        const remoteIp = normalizeRemoteIp(req?.socket?.remoteAddress || '');
        let peerKey = null;

        ws.on('message', (raw) => {
            try {
                const data = JSON.parse(raw.toString('utf8'));
                if (!data || typeof data !== 'object') return;

                if (data.type === 'handshake') {
                    const local = getLocalInfo();
                    const port = Number(data.fromPort);
                    const ip = isValidIpv4(data.fromIp) ? data.fromIp : remoteIp;

                    if (!isValidIpv4(ip) || !Number.isInteger(port) || port < 1 || port > 65535) {
                        ws.close();
                        return;
                    }

                    if (ip === local.ip && port === local.port) {
                        ws.close();
                        return;
                    }

                    const candidateKey = `${ip}:${port}`;
                    const existing = peers.get(candidateKey);
                    if (existing) {
                        if (existing.status === 'connected') {
                            ws.close();
                            return;
                        }
                        if (existing.status === 'connecting') {
                            const localKey = `${local.ip}:${local.port}`;
                            if (localKey < candidateKey) {
                                // Yield to our outgoing connection attempt
                                ws.close();
                                return;
                            }
                            // Replace outgoing connecting socket cleanly
                            try {
                                existing.socket?.close();
                            } catch {
                                // Ignore close error
                            }
                        }
                    }

                    peerKey = candidateKey;
                    peers.set(peerKey, {
                        socket: ws,
                        ip,
                        port,
                        direction: 'in',
                        status: 'connected'
                    });

                    sendPex(ws);
                    notifyStatusChanged();
                    if (typeof onPeerConnected === 'function') {
                        onPeerConnected(ws, peerKey);
                    }
                    return;
                }

                if (!peerKey) {
                    return;
                }

                handlePeerMessage(data, peerKey);
            } catch (err) {
                console.error('[P2P] Error handling peer message:', err.message);
            }
        });

        ws.on('close', () => {
            safeDeletePeer(peerKey, ws);
        });

        ws.on('error', (err) => {
            console.error(`[P2P] Socket error [${peerKey || remoteIp}]:`, err.message);
            safeDeletePeer(peerKey, ws);
        });
    }

    function connectToPeer(ip, port) {
        if (!isValidIpv4(ip)) return false;
        const parsedPort = Number(port);
        if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return false;

        const local = getLocalInfo();
        if (ip === local.ip && parsedPort === local.port) return false;

        const key = `${ip}:${parsedPort}`;
        if (peers.has(key)) return false;

        const ws = new WebSocket(`ws://${ip}:${parsedPort}/p2p`);
        peers.set(key, {
            socket: ws,
            ip,
            port: parsedPort,
            direction: 'out',
            status: 'connecting'
        });

        ws.on('open', () => {
            const current = peers.get(key);
            if (!current || current.socket !== ws) {
                ws.close();
                return;
            }

            peers.set(key, {
                socket: ws,
                ip,
                port: parsedPort,
                direction: 'out',
                status: 'connected'
            });

            const currentLocal = getLocalInfo();
            ws.send(JSON.stringify({
                type: 'handshake',
                fromIp: currentLocal.ip,
                fromPort: currentLocal.port
            }));

            sendPex(ws);
            notifyStatusChanged();
            if (typeof onPeerConnected === 'function') {
                onPeerConnected(ws, key);
            }
        });

        ws.on('message', (raw) => {
            try {
                const data = JSON.parse(raw.toString('utf8'));
                handlePeerMessage(data, key);
            } catch (err) {
                console.error(`[P2P] Error processing message from ${key}:`, err.message);
            }
        });

        ws.on('close', () => {
            safeDeletePeer(key, ws);
        });

        ws.on('error', (err) => {
            console.error(`[P2P] Outgoing error [${key}]:`, err.message);
            safeDeletePeer(key, ws);
        });

        return true;
    }

    function sendDirectSignedEvent(ws, username, eventType, payload) {
        if (!ws || ws.readyState !== WebSocket.OPEN || typeof eventType !== 'string' || !eventType) {
            return null;
        }
        const msgId = `${nodeId}-${Date.now()}-${++seq}`;
        const signedBody = {
            msgId,
            sender: username,
            eventType,
            payload
        };
        const meshMsg = {
            type: 'mesh-broadcast',
            ...signedBody,
            ttl: 1,
            senderPubKey: identity.publicKeyB64,
            senderFingerprint: identity.fingerprint,
            signature: identity.signPayload(signedBody)
        };
        ws.send(JSON.stringify(meshMsg));
        return msgId;
    }

    function broadcastLocalEvent(username, eventType, payload) {
        if (typeof eventType !== 'string' || !eventType) return null;

        const isCursor = eventType === 'cursor';
        const msgId = `${nodeId}-${Date.now()}-${++seq}`;
        const signedBody = {
            msgId,
            sender: username,
            eventType,
            payload
        };
        const meshMsg = {
            type: 'mesh-broadcast',
            ...signedBody,
            ttl: DEFAULT_MESH_TTL,
            senderPubKey: identity.publicKeyB64,
            senderFingerprint: identity.fingerprint,
            signature: identity.signPayload(signedBody)
        };

        addBoundedSeen(
            isCursor ? seenEphemeral : seenReliable,
            isCursor ? EPHEMERAL_SEEN_LIMIT : RELIABLE_SEEN_LIMIT,
            msgId
        );

        relayMessage(meshMsg, null);
        return msgId;
    }

    function disconnectAll() {
        for (const peer of peers.values()) {
            try {
                peer.socket?.close();
            } catch {
                // Ignore close error
            }
        }
        peers.clear();
        notifyStatusChanged();
    }

    function getStatus(hostingState = { isHosting: false, hostedLanName: '' }) {
        const local = getLocalInfo();
        const connectedPeers = [];
        for (const [key, peer] of peers.entries()) {
            if (peer.status === 'connected') {
                connectedPeers.push(key);
            }
        }

        let status = 'offline';
        if (hostingState.isHosting) {
            status = 'hosting';
        } else if (connectedPeers.length > 0) {
            status = 'connected';
        }

        return {
            status,
            lanName: hostingState.hostedLanName || '',
            peerCount: connectedPeers.length,
            localIp: local.ip,
            localPort: local.port,
            peers: connectedPeers,
            fingerprint: identity.fingerprint,
            rejectedTamperedCount
        };
    }

    return {
        peers,
        handleIncomingConnection,
        connectToPeer,
        broadcastLocalEvent,
        sendDirectSignedEvent,
        disconnectAll,
        getStatus
    };
}

module.exports = {
    createMeshManager
};
