import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const {
    extractTextFromPdfBuffer,
    createCourseDocStore,
    buildGroundedSystemPrompt
} = require('../src/server/courseRag.js');
const { createAppServer } = require('../src/server/httpServer.js');

test('createCourseDocStore ranks matching course document first and grounds prompt', () => {
    const store = createCourseDocStore();
    store.addDoc({
        title: 'CS401 Syllabus',
        content: 'Welcome to Applied AI. The midterm exam is scheduled for March 18 in Hall B. Attendance is 10%.'
    });
    store.addDoc({
        title: 'Lab 3 Instructions',
        content: 'In Lab 3 you will compare FedAvg and Krum aggregators under Gaussian poisoning.'
    });

    const hits = store.retrieve('When is the midterm exam?', 3);
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].title, 'CS401 Syllabus');
    assert.ok(hits[0].snippet.includes('March 18'));

    const sys = buildGroundedSystemPrompt('Base prompt', hits);
    assert.ok(sys.includes('INSTRUCTOR COURSE KNOWLEDGE BASE'));
    assert.ok(sys.includes('CS401 Syllabus'));

    const studentSys = buildGroundedSystemPrompt('Base prompt', hits, { includeTitles: false });
    assert.ok(studentSys.includes('March 18'));
    assert.equal(studentSys.includes('CS401 Syllabus'), false);
    assert.equal(studentSys.includes('Lab 3 Instructions'), false);
});

test('extractTextFromPdfBuffer extracts compressed PDF text operators', () => {
    const streamData = Buffer.from('BT /F1 12 Tf 72 712 Td (Midterm policy: open book) Tj ET', 'latin1');
    const compressed = zlib.deflateSync(streamData);
    const pdfBuf = Buffer.concat([
        Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressed.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
        compressed,
        Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
    ]);

    const extracted = extractTextFromPdfBuffer(pdfBuf);
    assert.ok(extracted.includes('Midterm policy: open book'), `Got: ${extracted}`);
});

test('Course documents API enforces professor-only upload/delete and grounds AI answers', async () => {
    const node = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1' });
    try {
        const base = `http://127.0.0.1:${node.port}`;

        const studentUpload = await fetch(`${base}/api/course-docs`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({
                role: 'student',
                title: 'Unauthorized Notes',
                content: 'Students must not upload'
            })
        });
        assert.equal(studentUpload.status, 403);

        const profUpload = await fetch(`${base}/api/course-docs`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({
                role: 'professor',
                uploadedBy: 'Prof. Ada',
                title: 'Grading Rubric',
                content: 'Final project accounts for 45% of the grade and requires a Model Card.'
            })
        });
        assert.equal(profUpload.status, 200);
        const profJson = await profUpload.json();
        assert.equal(profJson.docs.length, 1);

        const studentList = await fetch(`${base}/api/course-docs`, {
            headers: {
                'X-Pixels-Token': node.sessionToken,
                'X-Pixels-Role': 'student'
            }
        });
        assert.equal(studentList.status, 200);
        const studentListJson = await studentList.json();
        assert.equal(studentListJson.hasDocs, true);
        assert.deepEqual(studentListJson.docs, []);

        const studentDelete = await fetch(`${base}/api/course-docs/${profJson.doc.id}`, {
            method: 'DELETE',
            headers: {
                'X-Pixels-Token': node.sessionToken,
                'X-Pixels-Role': 'student'
            }
        });
        assert.equal(studentDelete.status, 403);

        // Student AI query is grounded without exposing source document filenames
        const studentAiRes = await fetch(`${base}/api/ai/generate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({
                apiKey: '',
                role: 'student',
                prompt: 'How much is the final project worth in the grade?'
            })
        });
        assert.equal(studentAiRes.status, 200);
        const studentAiJson = await studentAiRes.json();
        assert.equal(studentAiJson.grounded, true);
        assert.deepEqual(studentAiJson.citations, []);
        assert.ok(studentAiJson.response.includes('45%'));

        // Professor AI query includes full citations
        const profAiRes = await fetch(`${base}/api/ai/generate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({
                apiKey: '',
                role: 'professor',
                prompt: 'How much is the final project worth in the grade?'
            })
        });
        assert.equal(profAiRes.status, 200);
        const profAiJson = await profAiRes.json();
        assert.equal(profAiJson.grounded, true);
        assert.ok(profAiJson.citations.some((c) => c.title === 'Grading Rubric'));
    } finally {
        await node.close();
    }
});

test('Live 2-node P2P mesh auto-syncs professor course docs to late-joining student node', async () => {
    const profNode = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });
    const studentNode = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });

    let profUi = null;
    let studentUi = null;

    try {
        profUi = await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${profNode.port}/local-api?token=${encodeURIComponent(profNode.sessionToken)}`);
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });
        profUi.send(JSON.stringify({ type: 'START_LAN_SERVER', username: 'Prof. Ada', lanName: 'CARA-101' }));

        // Professor uploads document BEFORE student connects
        const uploadRes = await fetch(`http://127.0.0.1:${profNode.port}/api/course-docs`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': profNode.sessionToken
            },
            body: JSON.stringify({
                role: 'professor',
                uploadedBy: 'Prof. Ada',
                title: 'Lab 4 Privacy Rules',
                content: 'All submissions must maintain epsilon <= 3.0 at delta = 1e-5 using RDP.'
            })
        });
        assert.equal(uploadRes.status, 200);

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

        await new Promise((resolve, reject) => {
            const start = Date.now();
            const timer = setInterval(() => {
                if (studentMsgs.some((m) => m.type === 'COURSE_DOCS_UPDATED' && m.payload?.hasDocs === true)) {
                    clearInterval(timer);
                    resolve();
                } else if (Date.now() - start > 3000) {
                    clearInterval(timer);
                    reject(new Error('Timed out waiting for student node to sync course docs'));
                }
            }, 30);
        });

        const studentUpdate = [...studentMsgs].reverse().find((m) => m.type === 'COURSE_DOCS_UPDATED');
        assert.equal(studentUpdate.payload.hasDocs, true);
        assert.deepEqual(studentUpdate.payload.docs, []);

        const studentAiRes = await fetch(`http://127.0.0.1:${studentNode.port}/api/ai/generate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': studentNode.sessionToken
            },
            body: JSON.stringify({
                apiKey: '',
                role: 'student',
                prompt: 'What epsilon limit is required for Lab 4?'
            })
        });
        const studentAiJson = await studentAiRes.json();
        assert.equal(studentAiRes.status, 200);
        assert.equal(studentAiJson.grounded, true);
        assert.deepEqual(studentAiJson.citations, []);
        assert.ok(studentAiJson.response.includes('epsilon <= 3.0'));
    } finally {
        profUi?.close();
        studentUi?.close();
        await Promise.all([profNode.close(), studentNode.close()]);
    }
});
