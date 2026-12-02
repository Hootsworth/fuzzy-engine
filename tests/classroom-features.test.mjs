import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const { createClassroomPolicyStore } = require('../src/server/classroomPolicy.js');
const { createAppServer } = require('../src/server/httpServer.js');

test('createClassroomPolicyStore enforces per-student RPM, session cap, classroom cap, and never exposes apiKey', () => {
    const store = createClassroomPolicyStore();
    assert.equal(store.getPublicPolicy().sharedAi.maxOutputTokens, 2048);

    store.updatePolicy({
        blackboardLocked: true,
        apiKey: 'sk-prof-secret-1234567890',
        sharedAi: {
            enabled: true,
            perStudentPerMin: 2,
            perStudentSessionCap: 3,
            classroomSessionCap: 4,
            maxOutputTokens: 256
        }
    });

    const pub = store.getPublicPolicy('Alice');
    assert.equal(pub.blackboardLocked, true);
    assert.equal(pub.sharedAi.enabled, true);
    assert.equal(pub.sharedAi.hasKey, true);
    assert.equal(pub.sharedAi.maxOutputTokens, 256);
    assert.equal('apiKey' in pub.sharedAi, false);
    assert.equal(JSON.stringify(pub).includes('sk-prof-secret'), false);

    const t0 = 1_700_000_000_000;
    assert.equal(store.consumeQuota('Alice', t0).allowed, true);
    assert.equal(store.consumeQuota('Alice', t0 + 1000).allowed, true);

    const rpmBlocked = store.consumeQuota('Alice', t0 + 2000);
    assert.equal(rpmBlocked.allowed, false);
    assert.equal(rpmBlocked.rateLimited, true);
    assert.ok(rpmBlocked.reason.includes('Rate limit reached'));

    // Advance past 60s window: 3rd request for Alice succeeds, 4th hits perStudentSessionCap=3
    assert.equal(store.consumeQuota('Alice', t0 + 65000).allowed, true);
    const sessionBlocked = store.consumeQuota('Alice', t0 + 66000);
    assert.equal(sessionBlocked.allowed, false);
    assert.ok(sessionBlocked.reason.includes('session AI limit'));

    // Bob uses the 4th classroom request, then Charlie hits classroomSessionCap=4
    assert.equal(store.consumeQuota('Bob', t0 + 66000).allowed, true);
    const classBlocked = store.consumeQuota('Charlie', t0 + 66000);
    assert.equal(classBlocked.allowed, false);
    assert.ok(classBlocked.reason.includes('Classroom shared AI limit'));

    store.resetUsage();
    assert.equal(store.getPublicPolicy('Alice').sharedAi.classroomUsed, 0);
    assert.equal(store.consumeQuota('Alice', t0 + 67000).allowed, true);
});

test('Live 2-node P2P shared AI proxy enforces professor limits and never leaks professor API key', async () => {
    const cloudCalls = [];
    const mockFetch = async (url, init) => {
        const body = JSON.parse(init.body);
        cloudCalls.push({ url, auth: init.headers.Authorization, body });
        return {
            ok: true,
            status: 200,
            json: async () => ({
                choices: [{ message: { content: `Proxy answer #${cloudCalls.length}` } }]
            })
        };
    };

    const profNode = await createAppServer({
        startPort: 0,
        enableUdp: false,
        host: '127.0.0.1',
        localIp: '127.0.0.1',
        fetchImpl: mockFetch
    });
    const studentNode = await createAppServer({
        startPort: 0,
        enableUdp: false,
        host: '127.0.0.1',
        localIp: '127.0.0.1'
    });

    let profUi = null;
    let studentUi = null;

    try {
        profUi = await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${profNode.port}/local-api?token=${encodeURIComponent(profNode.sessionToken)}`);
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });
        profUi.send(JSON.stringify({ type: 'START_LAN_SERVER', username: 'Prof. Ada', lanName: 'CARA-101' }));

        const studentMsgs = [];
        studentUi = await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${studentNode.port}/local-api?token=${encodeURIComponent(studentNode.sessionToken)}`);
            ws.on('message', (raw) => studentMsgs.push(JSON.parse(raw.toString('utf8'))));
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });

        studentUi.send(JSON.stringify({
            type: 'JOIN_LAN',
            username: 'Maya',
            role: 'student',
            ip: '127.0.0.1',
            port: profNode.port
        }));

        await new Promise((r) => setTimeout(r, 120));

        // Professor shares key with strict limit: 2/min & 2/session
        const policyRes = await fetch(`http://127.0.0.1:${profNode.port}/api/classroom/policy`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': profNode.sessionToken
            },
            body: JSON.stringify({
                role: 'professor',
                apiKey: 'sk-prof-super-secret-abc123456',
                sharedAi: {
                    enabled: true,
                    perStudentPerMin: 2,
                    perStudentSessionCap: 2,
                    classroomSessionCap: 10,
                    maxOutputTokens: 200
                }
            })
        });
        assert.equal(policyRes.status, 200);

        await new Promise((r) => setTimeout(r, 150));

        const latestPolicyMsg = [...studentMsgs].reverse().find((m) => m.type === 'CLASSROOM_POLICY_UPDATED');
        assert.ok(latestPolicyMsg);
        assert.equal(latestPolicyMsg.payload.sharedAi.enabled, true);
        assert.equal(latestPolicyMsg.payload.sharedAi.hasKey, true);
        assert.equal(JSON.stringify(studentMsgs).includes('sk-prof-super-secret'), false);

        // Requests 1 and 2 succeed via professor's shared key with max_tokens=200
        for (let i = 1; i <= 2; i++) {
            const res = await fetch(`http://127.0.0.1:${studentNode.port}/api/ai/generate`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Pixels-Token': studentNode.sessionToken
                },
                body: JSON.stringify({
                    apiKey: '',
                    role: 'student',
                    prompt: `Question ${i}`
                })
            });
            assert.equal(res.status, 200);
            const data = await res.json();
            assert.equal(data.viaProfessorShare, true);
            assert.equal(data.response, `Proxy answer #${i}`);
            assert.equal(JSON.stringify(data).includes('sk-prof-super-secret'), false);
        }

        assert.equal(cloudCalls.length, 2);
        assert.equal(cloudCalls[0].body.max_tokens, 200);

        // Request 3 hits rate limit cleanly without calling OpenAI a 3rd time
        const res3 = await fetch(`http://127.0.0.1:${studentNode.port}/api/ai/generate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': studentNode.sessionToken
            },
            body: JSON.stringify({
                apiKey: '',
                role: 'student',
                prompt: 'Question 3 over limit'
            })
        });
        assert.equal(res3.status, 200);
        const data3 = await res3.json();
        assert.equal(data3.rateLimited, true);
        assert.ok(data3.warning.length > 0);
        assert.equal(cloudCalls.length, 2);
    } finally {
        profUi?.close();
        studentUi?.close();
        await profNode.close();
        await studentNode.close();
    }
});

test('Professor Black Board lock blocks student draw broadcasts across 2-node mesh', async () => {
    const profNode = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });
    const studentNode = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });

    let profUi = null;
    let studentUi = null;

    try {
        const profMsgs = [];
        profUi = await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${profNode.port}/local-api?token=${encodeURIComponent(profNode.sessionToken)}`);
            ws.on('message', (raw) => profMsgs.push(JSON.parse(raw.toString('utf8'))));
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });
        profUi.send(JSON.stringify({ type: 'START_LAN_SERVER', username: 'Prof. Ada', lanName: 'CARA-101' }));

        const studentMsgs = [];
        studentUi = await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${studentNode.port}/local-api?token=${encodeURIComponent(studentNode.sessionToken)}`);
            ws.on('message', (raw) => studentMsgs.push(JSON.parse(raw.toString('utf8'))));
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });

        studentUi.send(JSON.stringify({
            type: 'JOIN_LAN',
            username: 'Leo',
            role: 'student',
            ip: '127.0.0.1',
            port: profNode.port
        }));

        await new Promise((r) => setTimeout(r, 100));

        await fetch(`http://127.0.0.1:${profNode.port}/api/classroom/policy`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': profNode.sessionToken
            },
            body: JSON.stringify({ role: 'professor', blackboardLocked: true })
        });

        await new Promise((r) => setTimeout(r, 120));

        const lockUpdate = [...studentMsgs].reverse().find((m) => m.type === 'CLASSROOM_POLICY_UPDATED');
        assert.equal(lockUpdate?.payload?.blackboardLocked, true);

        studentUi.send(JSON.stringify({
            type: 'SEND_MSG',
            eventType: 'draw',
            payload: { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.5, color: '#f2f2f2' }
        }));

        await new Promise((r) => setTimeout(r, 100));
        const receivedDraw = profMsgs.filter((m) => m.type === 'RECV_MSG' && m.eventType === 'draw');
        assert.equal(receivedDraw.length, 0);

        // Professor drawing STILL reaches the student so students can watch Black Board live in view-only mode
        profUi.send(JSON.stringify({
            type: 'SEND_MSG',
            eventType: 'draw',
            payload: { x0: 0.2, y0: 0.2, x1: 0.8, y1: 0.8, color: '#00d992' }
        }));

        await new Promise((r) => setTimeout(r, 100));
        const studentReceivedDraw = studentMsgs.filter((m) => m.type === 'RECV_MSG' && m.eventType === 'draw');
        assert.equal(studentReceivedDraw.length, 1);
        assert.equal(studentReceivedDraw[0].payload.color, '#00d992');
    } finally {
        profUi?.close();
        studentUi?.close();
        await profNode.close();
        await studentNode.close();
    }
});
