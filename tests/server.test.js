const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { createAppServer } = require('../src/server/httpServer');

function connectLocalWs(port, token) {
    return new Promise((resolve, reject) => {
        const query = token !== undefined ? `?token=${encodeURIComponent(token)}` : '';
        const ws = new WebSocket(`ws://127.0.0.1:${port}/local-api${query}`);
        const messages = [];

        ws.on('message', (raw) => {
            try {
                messages.push(JSON.parse(raw.toString('utf8')));
            } catch {
                // Ignore
            }
        });

        ws.once('open', () => resolve({ ws, messages }));
        ws.once('error', (err) => reject(err));
    });
}

function waitForPredicate(fn, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const timer = setInterval(() => {
            const val = fn();
            if (val) {
                clearInterval(timer);
                resolve(val);
            } else if (Date.now() - started > timeoutMs) {
                clearInterval(timer);
                reject(new Error('Timed out waiting for condition'));
            }
        }, 25);
    });
}

test('HTTP security isolation: static root hidden, CSP set, Ollama auth & SSRF blocked', async () => {
    const node = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1' });
    try {
        const baseUrl = `http://127.0.0.1:${node.port}`;

        const rootRes = await fetch(`${baseUrl}/`);
        assert.equal(rootRes.status, 200);
        const csp = rootRes.headers.get('content-security-policy');
        assert.ok(csp && csp.includes("script-src 'self'"));

        const cssRes = await fetch(`${baseUrl}/styles/main.css`);
        assert.equal(cssRes.status, 200);

        const appJsRes = await fetch(`${baseUrl}/js/app.js`);
        assert.equal(appJsRes.status, 200);

        // Project source files must NOT be exposed over HTTP
        const serverJsRes = await fetch(`${baseUrl}/server.js`);
        assert.equal(serverJsRes.status, 404);

        const pkgRes = await fetch(`${baseUrl}/package.json`);
        assert.equal(pkgRes.status, 404);

        // Ollama proxy requires X-Pixels-Token
        const noAuthRes = await fetch(`${baseUrl}/api/ollama/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: 'hi' })
        });
        assert.equal(noAuthRes.status, 403);

        // SSRF attempts with valid token must be rejected with 400
        for (const badHost of ['http://169.254.169.254/latest/meta-data', 'http://example.com:11434', 'file:///etc/passwd']) {
            const ssrfRes = await fetch(`${baseUrl}/api/ollama/generate`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Pixels-Token': node.sessionToken
                },
                body: JSON.stringify({ host: badHost, prompt: 'hi' })
            });
            assert.equal(ssrfRes.status, 400, `Expected 400 for SSRF host ${badHost}`);
        }
    } finally {
        await node.close();
    }
});

test('Local WebSocket auth & multi-client support', async () => {
    const node = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1' });
    let client1 = null;
    let client2 = null;
    try {
        await assert.rejects(() => connectLocalWs(node.port, undefined));
        await assert.rejects(() => connectLocalWs(node.port, 'invalid-token'));

        client1 = await connectLocalWs(node.port, node.sessionToken);
        client2 = await connectLocalWs(node.port, node.sessionToken);

        await waitForPredicate(() =>
            client1.messages.some((m) => m.type === 'STATUS') &&
            client2.messages.some((m) => m.type === 'STATUS')
        );

        // Closing client1 must not break client2
        client1.ws.close();
        client1 = null;
        const countBefore = client2.messages.length;
        client2.ws.send(JSON.stringify({ type: 'START_LAN_SERVER', username: 'Prof', lanName: 'Lab1' }));

        await waitForPredicate(() =>
            client2.messages.slice(countBefore).some((m) => m.type === 'STATUS' && m.payload.status === 'hosting')
        );
    } finally {
        client1?.ws.close();
        client2?.ws.close();
        await node.close();
    }
});

test('3-node cyclic mesh delivers chat & cursor once each without storm, and duplicate close does not evict live peer', async () => {
    const nodeA = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });
    const nodeB = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });
    const nodeC = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });

    // Force loopback IP on nodes so P2P connects to 127.0.0.1 cleanly in test
    const origGetStatus = nodeA.mesh.getStatus;
    assert.ok(typeof origGetStatus === 'function');

    let uiA = null;
    let uiB = null;
    let uiC = null;
    let dupWs = null;

    try {
        uiA = await connectLocalWs(nodeA.port, nodeA.sessionToken);
        uiB = await connectLocalWs(nodeB.port, nodeB.sessionToken);
        uiC = await connectLocalWs(nodeC.port, nodeC.sessionToken);

        // Connect A -> B, B -> C, C -> A (forming a triangle cycle)
        const ip = nodeA.localIp;
        uiA.ws.send(JSON.stringify({ type: 'JOIN_LAN', username: 'Alice', ip, port: nodeB.port }));
        uiB.ws.send(JSON.stringify({ type: 'JOIN_LAN', username: 'Bob', ip, port: nodeC.port }));
        uiC.ws.send(JSON.stringify({ type: 'JOIN_LAN', username: 'Carol', ip, port: nodeA.port }));

        await waitForPredicate(() =>
            nodeA.mesh.peers.size >= 1 &&
            nodeB.mesh.peers.size >= 1 &&
            nodeC.mesh.peers.size >= 1
        );

        // Give PEX handshakes a moment to settle into full triangle
        await new Promise((r) => setTimeout(r, 250));

        // Send 1 chat and 1 cursor broadcast from Node A
        uiA.ws.send(JSON.stringify({
            type: 'SEND_MSG',
            eventType: 'chat',
            payload: { user: 'Alice', channel: '#general', msg: 'hello-triangle' }
        }));
        uiA.ws.send(JSON.stringify({
            type: 'SEND_MSG',
            eventType: 'cursor',
            payload: { user: 'Alice', x: 0.5, y: 0.5, color: '#1a1a1a' }
        }));

        await waitForPredicate(() =>
            uiB.messages.some((m) => m.type === 'RECV_MSG' && m.eventType === 'chat') &&
            uiB.messages.some((m) => m.type === 'RECV_MSG' && m.eventType === 'cursor') &&
            uiC.messages.some((m) => m.type === 'RECV_MSG' && m.eventType === 'chat') &&
            uiC.messages.some((m) => m.type === 'RECV_MSG' && m.eventType === 'cursor')
        );

        // Wait to confirm no cyclic amplification occurs
        await new Promise((r) => setTimeout(r, 250));

        const bChats = uiB.messages.filter((m) => m.type === 'RECV_MSG' && m.eventType === 'chat');
        const bCursors = uiB.messages.filter((m) => m.type === 'RECV_MSG' && m.eventType === 'cursor');
        const cChats = uiC.messages.filter((m) => m.type === 'RECV_MSG' && m.eventType === 'chat');
        const cCursors = uiC.messages.filter((m) => m.type === 'RECV_MSG' && m.eventType === 'cursor');

        assert.equal(bChats.length, 1);
        assert.equal(bCursors.length, 1);
        assert.equal(cChats.length, 1);
        assert.equal(cCursors.length, 1);

        // Duplicate socket close guard: open a duplicate handshake to nodeB pretending to be nodeA
        const peersBefore = nodeB.mesh.peers.size;
        dupWs = new WebSocket(`ws://127.0.0.1:${nodeB.port}/p2p`);
        await new Promise((resolve) => {
            dupWs.once('open', () => {
                dupWs.send(JSON.stringify({
                    type: 'handshake',
                    fromIp: nodeA.localIp,
                    fromPort: nodeA.port
                }));
            });
            dupWs.once('close', () => resolve());
        });
        dupWs = null;

        await new Promise((r) => setTimeout(r, 100));
        assert.equal(nodeB.mesh.peers.size, peersBefore);
    } finally {
        dupWs?.close();
        uiA?.ws.close();
        uiB?.ws.close();
        uiC?.ws.close();
        await Promise.all([nodeA.close(), nodeB.close(), nodeC.close()]);
    }
});
