const crypto = require('crypto');
const http = require('http');
const path = require('path');
const express = require('express');
const WebSocket = require('ws');
const {
    UDP_PORT,
    DEFAULT_HTTP_PORT,
    isLoopbackAddress,
    validateOllamaHost,
    getLocalNetworkInfo
} = require('./config');
const { createDiscoveryService } = require('./discovery');
const { createMeshManager } = require('./mesh');
const { createAuditLedger } = require('./ledger');
const { detectCompilers, executeCode } = require('./codeRunner');
const { generateWithAutoDetect, verifyApiKey } = require('./aiRouter');

function constantTimeTokenMatch(expected, candidate) {
    if (typeof candidate !== 'string' || candidate.length !== expected.length) {
        return false;
    }
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(candidate));
}

function listenWithPortRetry(server, startPort, host) {
    return new Promise((resolve, reject) => {
        let port = startPort;

        function onError(err) {
            if (err.code === 'EADDRINUSE' && port !== 0) {
                port += 1;
                server.listen(port, host);
            } else {
                server.off('listening', onListening);
                reject(err);
            }
        }

        function onListening() {
            server.off('error', onError);
            const addr = server.address();
            resolve(typeof addr === 'object' && addr ? addr.port : port);
        }

        server.on('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
    });
}

async function createAppServer(options = {}) {
    const startPort = options.startPort !== undefined ? options.startPort : DEFAULT_HTTP_PORT;
    const udpPort = options.udpPort !== undefined ? options.udpPort : UDP_PORT;
    const enableUdp = options.enableUdp !== undefined ? options.enableUdp : true;
    const host = options.host || '0.0.0.0';

    const sessionToken = crypto.randomBytes(24).toString('hex');
    const netInfo = options.localIp
        ? { ip: options.localIp, netmask: '255.0.0.0', broadcastAddress: '255.255.255.255' }
        : getLocalNetworkInfo();
    let boundPort = startPort;
    let username = '';

    const localClients = new Set();
    const ledger = createAuditLedger();

    function appendAudit(type, actor, data) {
        const entry = ledger.append({ type, actor, data });
        sendToLocalClients({
            type: 'AUDIT_ENTRY',
            payload: entry
        });
        return entry;
    }

    function getLocalInfo() {
        return {
            ip: netInfo.ip,
            netmask: netInfo.netmask,
            broadcastAddress: netInfo.broadcastAddress,
            port: boundPort
        };
    }

    function sendToLocalClients(payloadObj) {
        const raw = JSON.stringify(payloadObj);
        for (const ws of localClients) {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(raw);
            }
        }
    }

    const discovery = createDiscoveryService({
        getLocalInfo,
        onLansChanged: (lans) => {
            sendToLocalClients({
                type: 'DISCOVERED_LANS',
                payload: { lans }
            });
        }
    });

    const mesh = createMeshManager({
        getLocalInfo,
        onPeerMessage: ({ eventType, payload, sender, verified, senderFingerprint }) => {
            if (eventType === 'fl_update' || eventType === 'fl_global') {
                appendAudit(`PEER_${eventType.toUpperCase()}`, sender || 'peer', {
                    senderFingerprint,
                    datasetKey: payload?.datasetKey,
                    round: payload?.round
                });
            }
            sendToLocalClients({
                type: 'RECV_MSG',
                eventType,
                payload,
                verified,
                senderFingerprint
            });
        },
        onStatusChanged: () => {
            sendStatus();
        }
    });

    function sendStatus(targetWs = null) {
        const msg = {
            type: 'STATUS',
            payload: mesh.getStatus(discovery.getHostingState())
        };
        if (targetWs) {
            if (targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(JSON.stringify(msg));
            }
            return;
        }
        sendToLocalClients(msg);
    }

    function sendDiscoveredLans(targetWs = null) {
        const msg = {
            type: 'DISCOVERED_LANS',
            payload: { lans: discovery.getDiscoveredLans() }
        };
        if (targetWs) {
            if (targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(JSON.stringify(msg));
            }
            return;
        }
        sendToLocalClients(msg);
    }

    function handleLocalMessage(data) {
        if (!data || typeof data !== 'object') return;
        switch (data.type) {
            case 'START_LAN_SERVER':
                username = typeof data.username === 'string' ? data.username.trim().slice(0, 64) : '';
                discovery.startHosting(data.lanName);
                sendStatus();
                break;

            case 'JOIN_LAN':
                username = typeof data.username === 'string' ? data.username.trim().slice(0, 64) : '';
                mesh.connectToPeer(data.ip, data.port);
                break;

            case 'DISCONNECT':
                discovery.stopHosting();
                mesh.disconnectAll();
                sendStatus();
                break;

            case 'SEND_MSG':
                mesh.broadcastLocalEvent(username, data.eventType, data.payload);
                if (data.eventType === 'fl_update' || data.eventType === 'fl_global') {
                    appendAudit(`LOCAL_${data.eventType.toUpperCase()}`, username || 'local', {
                        datasetKey: data.payload?.datasetKey,
                        round: data.payload?.round
                    });
                }
                break;

            case 'LOG_AUDIT':
                if (data.entry && typeof data.entry === 'object') {
                    appendAudit(data.entry.type || 'AUDIT', username || 'local', data.entry.data || {});
                }
                break;

            default:
                break;
        }
    }

    const app = express();
    app.disable('x-powered-by');

    // Enforce loopback-only access for HTTP UI & local APIs
    app.use((req, res, next) => {
        if (!isLoopbackAddress(req.socket.remoteAddress)) {
            return res.status(403).json({ error: 'Local UI and API are restricted to localhost.' });
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:;"
        );
        next();
    });

    app.use(express.json({ limit: '10mb' }));
    app.use(express.static(path.join(__dirname, '../../public')));

    app.get('/api/local-token', (req, res) => {
        const origin = req.headers.origin;
        if (origin) {
            const allowedOrigins = new Set([
                `http://localhost:${boundPort}`,
                `http://127.0.0.1:${boundPort}`
            ]);
            if (!allowedOrigins.has(origin)) {
                return res.status(403).json({ error: 'Invalid origin for local token.' });
            }
        }
        res.json({ token: sessionToken });
    });

    app.get('/api/audit-ledger', (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }
        res.json({
            entries: ledger.getEntries(),
            verification: ledger.verifyChain()
        });
    });

    app.get('/api/code/languages', async (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }
        const compilers = await detectCompilers();
        res.json(compilers);
    });

    app.post('/api/code/run', async (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }

        try {
            const result = await executeCode({
                language: req.body?.language,
                code: req.body?.code,
                stdin: req.body?.stdin
            });
            appendAudit('CODE_RUN', username || 'local', {
                language: result.language,
                ok: result.ok,
                phase: result.phase,
                exitCode: result.exitCode
            });
            res.json(result);
        } catch (err) {
            res.status(400).json({ error: err.message });
        }
    });

    app.post('/api/ai/detect', async (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }
        const info = await verifyApiKey({
            apiKey: req.body?.apiKey,
            verify: Boolean(req.body?.verify)
        });
        res.json(info);
    });

    app.post('/api/ai/generate', async (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }

        try {
            const result = await generateWithAutoDetect({
                apiKey: req.body?.apiKey,
                prompt: req.body?.prompt,
                system: req.body?.system,
                offlineFallbackText: req.body?.offlineFallbackText
            });
            appendAudit('AI_QUERY', username || 'local', {
                provider: result.provider,
                modelLabel: result.modelLabel,
                detectionMethod: result.detectionMethod
            });
            res.json(result);
        } catch (err) {
            res.status(400).json({ error: err.message });
        }
    });

    app.post('/api/ollama/generate', async (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }

        let validatedOrigin;
        try {
            validatedOrigin = validateOllamaHost(req.body?.host);
        } catch (err) {
            return res.status(400).json({ error: err.message });
        }

        const endpoint = `${validatedOrigin}/api/generate`;
        const payload = {
            model: typeof req.body?.model === 'string' && req.body.model.trim()
                ? req.body.model.trim()
                : 'qwen2.5-coder:latest',
            prompt: typeof req.body?.prompt === 'string' ? req.body.prompt : '',
            stream: false
        };
        if (typeof req.body?.system === 'string' && req.body.system.trim()) {
            payload.system = req.body.system.slice(0, 8000);
        }

        try {
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(30000)
            });
            if (!response.ok) {
                return res.status(response.status).json({ error: `Ollama error: ${response.statusText}` });
            }
            const data = await response.json();
            res.json(data);
        } catch (err) {
            res.status(502).json({ error: `Could not connect to Ollama at ${validatedOrigin}: ${err.message}` });
        }
    });

    const server = http.createServer(app);
    const wssLocal = new WebSocket.Server({ noServer: true });
    const wssP2P = new WebSocket.Server({ noServer: true });

    server.on('upgrade', (request, socket, head) => {
        let parsedUrl;
        try {
            parsedUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
        } catch {
            socket.destroy();
            return;
        }

        if (parsedUrl.pathname === '/local-api') {
            const token = parsedUrl.searchParams.get('token');
            if (!isLoopbackAddress(request.socket.remoteAddress) || !constantTimeTokenMatch(sessionToken, token)) {
                socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
                socket.destroy();
                return;
            }
            wssLocal.handleUpgrade(request, socket, head, (ws) => {
                wssLocal.emit('connection', ws, request);
            });
        } else if (parsedUrl.pathname === '/p2p') {
            wssP2P.handleUpgrade(request, socket, head, (ws) => {
                wssP2P.emit('connection', ws, request);
            });
        } else {
            socket.destroy();
        }
    });

    wssLocal.on('connection', (ws) => {
        localClients.add(ws);
        sendStatus(ws);
        sendDiscoveredLans(ws);

        ws.on('message', (raw) => {
            try {
                const data = JSON.parse(raw.toString('utf8'));
                handleLocalMessage(data);
            } catch (err) {
                console.error('[Local API] Invalid JSON message:', err.message);
            }
        });

        ws.on('close', () => {
            localClients.delete(ws);
        });
    });

    wssP2P.on('connection', (ws, req) => {
        mesh.handleIncomingConnection(ws, req);
    });

    boundPort = await listenWithPortRetry(server, startPort, host);

    if (enableUdp) {
        discovery.start(udpPort);
    }

    async function close() {
        discovery.stop();
        mesh.disconnectAll();

        for (const ws of localClients) {
            try {
                ws.close();
            } catch {
                // Ignore close error
            }
        }
        localClients.clear();

        await Promise.all([
            new Promise((resolve) => wssLocal.close(() => resolve())),
            new Promise((resolve) => wssP2P.close(() => resolve())),
            new Promise((resolve) => server.close(() => resolve()))
        ]);
    }

    return {
        server,
        port: boundPort,
        sessionToken,
        localIp: netInfo.ip,
        mesh,
        discovery,
        ledger,
        close
    };
}

module.exports = {
    createAppServer
};
