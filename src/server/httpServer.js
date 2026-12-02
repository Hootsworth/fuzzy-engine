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
const {
    extractTextFromPdfBuffer,
    createCourseDocStore,
    buildGroundedSystemPrompt,
    buildGroundedOfflineAnswer
} = require('./courseRag');
const { createClassroomPolicyStore } = require('./classroomPolicy');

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
    const fetchImpl = options.fetchImpl || fetch;

    const sessionToken = crypto.randomBytes(24).toString('hex');
    const netInfo = options.localIp
        ? { ip: options.localIp, netmask: '255.0.0.0', broadcastAddress: '255.255.255.255' }
        : getLocalNetworkInfo();
    let boundPort = startPort;
    let username = '';
    let localRole = 'student';

    const localClients = new Set();
    const ledger = createAuditLedger();
    const courseStore = createCourseDocStore();
    const policyStore = createClassroomPolicyStore();
    let remotePolicy = policyStore.getPublicPolicy();
    const pendingAiProxies = new Map();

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

    function getActivePublicPolicy(studentKey = '') {
        return localRole === 'professor'
            ? policyStore.getPublicPolicy(studentKey)
            : remotePolicy;
    }

    function broadcastPolicyToLocal(targetWs = null) {
        const msg = {
            type: 'CLASSROOM_POLICY_UPDATED',
            payload: getActivePublicPolicy(username)
        };
        if (targetWs) {
            if (targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(JSON.stringify(msg));
            }
            return;
        }
        sendToLocalClients(msg);
    }

    function clearPendingProxies() {
        for (const [, entry] of pendingAiProxies.entries()) {
            clearTimeout(entry.timer);
            entry.resolve({
                ok: false,
                error: 'Connection closed before instructor response arrived.'
            });
        }
        pendingAiProxies.clear();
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
        onPeerConnected: (ws) => {
            if (localRole === 'professor') {
                if (courseStore.listSummaries().length > 0) {
                    mesh.sendDirectSignedEvent(ws, username || 'Professor', 'course_docs_sync', {
                        docs: courseStore.exportSnapshot(),
                        senderRole: 'professor',
                        instructor: username || 'Professor'
                    });
                }
                mesh.sendDirectSignedEvent(ws, username || 'Professor', 'classroom_policy_sync', {
                    senderRole: 'professor',
                    instructor: username || 'Professor',
                    policy: policyStore.getPublicPolicy()
                });
            }
        },
        onPeerMessage: ({ eventType, payload, sender, verified, senderFingerprint }) => {
            if (eventType === 'course_docs_sync') {
                if (payload?.senderRole === 'professor' && Array.isArray(payload.docs)) {
                    const docs = courseStore.replaceAll(payload.docs);
                    appendAudit('COURSE_DOCS_SYNCED', sender || 'professor', {
                        count: docs.length,
                        senderFingerprint
                    });
                    sendToLocalClients({
                        type: 'COURSE_DOCS_UPDATED',
                        payload: {
                            hasDocs: docs.length > 0,
                            docs: localRole === 'professor' ? docs : [],
                            syncedFrom: payload.instructor || sender || 'Professor'
                        }
                    });
                }
                return;
            }
            if (eventType === 'classroom_policy_sync') {
                if (payload?.senderRole === 'professor' && localRole !== 'professor' && payload.policy) {
                    const prevStudentUsed = remotePolicy?.sharedAi?.studentUsed || 0;
                    const synced = payload.policy;
                    remotePolicy = {
                        ...synced,
                        sharedAi: {
                            ...synced.sharedAi,
                            studentUsed: synced.sharedAi?.classroomUsed === 0 ? 0 : prevStudentUsed,
                            studentRemaining: Math.max(
                                0,
                                (synced.sharedAi?.perStudentSessionCap || 25) - (synced.sharedAi?.classroomUsed === 0 ? 0 : prevStudentUsed)
                            )
                        }
                    };
                    broadcastPolicyToLocal();
                }
                return;
            }
            if (eventType === 'ai_proxy_request') {
                if (localRole === 'professor' && payload?.requestId && typeof payload?.prompt === 'string') {
                    const studentId = senderFingerprint || payload.studentName || sender || 'student';
                    const quota = policyStore.consumeQuota(studentId);
                    if (!quota.allowed) {
                        mesh.broadcastLocalEvent(username || 'Professor', 'ai_proxy_response', {
                            requestId: payload.requestId,
                            targetStudent: payload.studentName || sender || 'Student',
                            ok: false,
                            rateLimited: Boolean(quota.rateLimited),
                            error: quota.reason,
                            policy: policyStore.getPublicPolicy(studentId)
                        });
                        broadcastPolicyToLocal();
                        return;
                    }

                    const retrieved = courseStore.retrieve(payload.prompt || '', 4);
                    const groundedSystem = buildGroundedSystemPrompt(payload.system || '', retrieved, {
                        includeTitles: false
                    });
                    const groundedOffline = retrieved.length > 0
                        ? buildGroundedOfflineAnswer(payload.prompt || '', retrieved, { includeTitles: false })
                        : payload.offlineFallbackText;

                    Promise.resolve(
                        generateWithAutoDetect({
                            apiKey: policyStore.getSharedApiKey(),
                            prompt: payload.prompt,
                            system: groundedSystem,
                            maxTokens: quota.maxOutputTokens,
                            offlineFallbackText: groundedOffline,
                            fetchImpl,
                            allowEnvFallback: false
                        })
                    ).then((result) => {
                        appendAudit('SHARED_AI_PROXY', payload.studentName || sender || 'student', {
                            senderFingerprint,
                            grounded: retrieved.length > 0,
                            classroomRemaining: quota.remainingClassroom
                        });
                        broadcastPolicyToLocal();
                        mesh.broadcastLocalEvent(username || 'Professor', 'ai_proxy_response', {
                            requestId: payload.requestId,
                            targetStudent: payload.studentName || sender || 'Student',
                            ok: true,
                            response: result.response,
                            truncated: Boolean(result.truncated),
                            grounded: retrieved.length > 0,
                            viaProfessorShare: true,
                            warning: result.warning,
                            quotaRemaining: {
                                student: quota.remainingStudent,
                                classroom: quota.remainingClassroom
                            },
                            policy: policyStore.getPublicPolicy(studentId)
                        });
                    }).catch((err) => {
                        mesh.broadcastLocalEvent(username || 'Professor', 'ai_proxy_response', {
                            requestId: payload.requestId,
                            targetStudent: payload.studentName || sender || 'Student',
                            ok: false,
                            rateLimited: false,
                            error: err.message || 'Instructor AI proxy failed.',
                            policy: policyStore.getPublicPolicy(studentId)
                        });
                    });
                }
                return;
            }
            if (eventType === 'ai_proxy_response') {
                if (payload?.requestId && pendingAiProxies.has(payload.requestId)) {
                    const entry = pendingAiProxies.get(payload.requestId);
                    pendingAiProxies.delete(payload.requestId);
                    clearTimeout(entry.timer);
                    if (payload.policy && localRole !== 'professor') {
                        remotePolicy = payload.policy;
                        broadcastPolicyToLocal();
                    }
                    entry.resolve(payload);
                }
                return;
            }
            if ((eventType === 'draw' || eventType === 'cursor')) {
                const locked = localRole === 'professor'
                    ? policyStore.isBlackboardLocked()
                    : Boolean(remotePolicy.blackboardLocked);
                if (locked && localRole === 'professor') {
                    return;
                }
            }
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

    function broadcastPolicyToMesh() {
        if (localRole !== 'professor') return;
        mesh.broadcastLocalEvent(username || 'Professor', 'classroom_policy_sync', {
            senderRole: 'professor',
            instructor: username || 'Professor',
            policy: policyStore.getPublicPolicy()
        });
    }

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
                localRole = 'professor';
                discovery.startHosting(data.lanName);
                sendStatus();
                sendToLocalClients({
                    type: 'COURSE_DOCS_UPDATED',
                    payload: { hasDocs: courseStore.listSummaries().length > 0, docs: courseStore.listSummaries() }
                });
                broadcastPolicyToLocal();
                break;

            case 'JOIN_LAN':
                username = typeof data.username === 'string' ? data.username.trim().slice(0, 64) : '';
                localRole = data.role === 'professor' ? 'professor' : 'student';
                mesh.connectToPeer(data.ip, data.port);
                sendToLocalClients({
                    type: 'COURSE_DOCS_UPDATED',
                    payload: {
                        hasDocs: courseStore.listSummaries().length > 0,
                        docs: localRole === 'professor' ? courseStore.listSummaries() : []
                    }
                });
                broadcastPolicyToLocal();
                break;

            case 'SET_ROLE':
                localRole = data.role === 'professor' ? 'professor' : 'student';
                sendToLocalClients({
                    type: 'COURSE_DOCS_UPDATED',
                    payload: {
                        hasDocs: courseStore.listSummaries().length > 0,
                        docs: localRole === 'professor' ? courseStore.listSummaries() : []
                    }
                });
                broadcastPolicyToLocal();
                break;

            case 'DISCONNECT':
                clearPendingProxies();
                remotePolicy = createClassroomPolicyStore().getPublicPolicy();
                discovery.stopHosting();
                mesh.disconnectAll();
                sendStatus();
                broadcastPolicyToLocal();
                break;

            case 'SEND_MSG':
                if (
                    localRole !== 'professor' &&
                    remotePolicy.blackboardLocked &&
                    (data.eventType === 'draw' || data.eventType === 'cursor')
                ) {
                    break;
                }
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

    app.get('/api/course-docs', (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }
        const docs = courseStore.listSummaries();
        const role = req.get('X-Pixels-Role') || localRole;
        res.json({
            hasDocs: docs.length > 0,
            docs: role === 'professor' ? docs : []
        });
    });

    app.post('/api/course-docs', (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }

        const role = req.body?.role || req.get('X-Pixels-Role');
        if (role !== 'professor') {
            return res.status(403).json({ error: 'Only professors can upload course documents.' });
        }
        localRole = 'professor';

        try {
            let textContent = typeof req.body?.content === 'string' ? req.body.content : '';
            if (!textContent.trim() && typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
                const rawBuf = Buffer.from(req.body.fileBase64, 'base64');
                const mime = String(req.body?.mimeType || '').toLowerCase();
                const titleLower = String(req.body?.title || '').toLowerCase();
                if (mime === 'application/pdf' || titleLower.endsWith('.pdf')) {
                    textContent = extractTextFromPdfBuffer(rawBuf);
                } else {
                    textContent = rawBuf.toString('utf8');
                }
            }

            const uploadedBy = typeof req.body?.uploadedBy === 'string' && req.body.uploadedBy.trim()
                ? req.body.uploadedBy.trim().slice(0, 64)
                : (username || 'Professor');

            const summary = courseStore.addDoc({
                title: req.body?.title,
                content: textContent,
                uploadedBy
            });

            const docs = courseStore.listSummaries();
            appendAudit('COURSE_DOC_ADDED', uploadedBy, {
                docId: summary.id,
                title: summary.title,
                chunkCount: summary.chunkCount
            });
            sendToLocalClients({
                type: 'COURSE_DOCS_UPDATED',
                payload: {
                    hasDocs: docs.length > 0,
                    docs: localRole === 'professor' ? docs : []
                }
            });
            mesh.broadcastLocalEvent(uploadedBy, 'course_docs_sync', {
                docs: courseStore.exportSnapshot(),
                senderRole: 'professor',
                instructor: uploadedBy
            });

            res.json({ ok: true, doc: summary, docs });
        } catch (err) {
            res.status(400).json({ error: err.message });
        }
    });

    app.delete('/api/course-docs/:id', (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }

        const role = req.get('X-Pixels-Role') || req.body?.role;
        if (role !== 'professor') {
            return res.status(403).json({ error: 'Only professors can delete course documents.' });
        }

        const removed = courseStore.removeDoc(req.params.id);
        if (!removed) {
            return res.status(404).json({ error: 'Course document not found.' });
        }

        const docs = courseStore.listSummaries();
        appendAudit('COURSE_DOC_REMOVED', username || 'Professor', { docId: req.params.id });
        sendToLocalClients({
            type: 'COURSE_DOCS_UPDATED',
            payload: {
                hasDocs: docs.length > 0,
                docs: localRole === 'professor' ? docs : []
            }
        });
        mesh.broadcastLocalEvent(username || 'Professor', 'course_docs_sync', {
            docs: courseStore.exportSnapshot(),
            senderRole: 'professor',
            instructor: username || 'Professor'
        });

        res.json({ ok: true, docs });
    });

    app.get('/api/classroom/policy', (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }
        res.json({
            ok: true,
            policy: getActivePublicPolicy(username)
        });
    });

    app.post('/api/classroom/policy', (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }

        const role = req.body?.role || req.get('X-Pixels-Role') || localRole;
        if (role !== 'professor') {
            return res.status(403).json({ error: 'Only professors can change classroom policy.' });
        }
        localRole = 'professor';

        const policy = policyStore.updatePolicy(req.body || {});
        appendAudit('CLASSROOM_POLICY_UPDATED', username || 'Professor', {
            blackboardLocked: policy.blackboardLocked,
            sharedAiEnabled: policy.sharedAi.enabled,
            perStudentPerMin: policy.sharedAi.perStudentPerMin,
            perStudentSessionCap: policy.sharedAi.perStudentSessionCap,
            classroomSessionCap: policy.sharedAi.classroomSessionCap
        });
        broadcastPolicyToLocal();
        broadcastPolicyToMesh();
        res.json({ ok: true, policy });
    });

    app.post('/api/ai/detect', async (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }
        const info = await verifyApiKey({
            apiKey: req.body?.apiKey,
            verify: Boolean(req.body?.verify),
            fetchImpl
        });
        res.json(info);
    });

    app.post('/api/ai/generate', async (req, res) => {
        const providedToken = req.get('X-Pixels-Token');
        if (!constantTimeTokenMatch(sessionToken, providedToken)) {
            return res.status(403).json({ error: 'Unauthorized local API request.' });
        }

        try {
            const role = req.body?.role || localRole;
            const includeTitles = role === 'professor';
            const retrieved = courseStore.retrieve(req.body?.prompt || '', 4);
            const groundedSystem = buildGroundedSystemPrompt(req.body?.system || '', retrieved, {
                includeTitles
            });
            const groundedOffline = retrieved.length > 0
                ? buildGroundedOfflineAnswer(req.body?.prompt || '', retrieved, { includeTitles })
                : req.body?.offlineFallbackText;
            const grounded = retrieved.length > 0;
            const hasOwnKey = typeof req.body?.apiKey === 'string' && req.body.apiKey.trim().length > 0;

            // Route student requests through the professor's shared key when active and no own key is set
            if (
                role !== 'professor' &&
                !hasOwnKey &&
                remotePolicy.sharedAi?.enabled &&
                remotePolicy.sharedAi?.hasKey &&
                mesh.getStatus().peerCount > 0
            ) {
                const requestId = crypto.randomBytes(10).toString('hex');
                const proxyResult = await new Promise((resolve) => {
                    const timer = setTimeout(() => {
                        pendingAiProxies.delete(requestId);
                        resolve({
                            ok: false,
                            timedOut: true,
                            error: 'Instructor shared AI request timed out.'
                        });
                    }, 26000);
                    pendingAiProxies.set(requestId, { resolve, timer });
                    mesh.broadcastLocalEvent(username || 'Student', 'ai_proxy_request', {
                        requestId,
                        studentName: username || 'Student',
                        prompt: req.body?.prompt || '',
                        system: req.body?.system || '',
                        offlineFallbackText: req.body?.offlineFallbackText || ''
                    });
                });

                if (proxyResult.ok) {
                    return res.json({
                        ok: true,
                        response: proxyResult.response,
                        truncated: Boolean(proxyResult.truncated),
                        grounded: Boolean(proxyResult.grounded || grounded),
                        citations: [],
                        viaProfessorShare: true,
                        quotaRemaining: proxyResult.quotaRemaining,
                        warning: proxyResult.warning
                    });
                }

                if (proxyResult.rateLimited) {
                    const localFallback = await generateWithAutoDetect({
                        apiKey: '',
                        prompt: req.body?.prompt,
                        system: groundedSystem,
                        offlineFallbackText: groundedOffline,
                        fetchImpl,
                        allowEnvFallback: false
                    });
                    return res.json({
                        ...localFallback,
                        grounded,
                        citations: [],
                        rateLimited: true,
                        warning: proxyResult.error
                    });
                }
            }

            const effectiveKey = (!hasOwnKey && role === 'professor' && policyStore.getSharedApiKey())
                ? policyStore.getSharedApiKey()
                : req.body?.apiKey;

            const result = await generateWithAutoDetect({
                apiKey: effectiveKey,
                prompt: req.body?.prompt,
                system: groundedSystem,
                offlineFallbackText: groundedOffline,
                fetchImpl
            });
            const citations = role === 'professor'
                ? retrieved.map((r) => ({
                    docId: r.docId,
                    title: r.title,
                    snippet: r.snippet.slice(0, 180),
                    score: r.score
                }))
                : [];
            appendAudit('AI_QUERY', username || 'local', {
                provider: result.provider,
                modelLabel: result.modelLabel,
                detectionMethod: result.detectionMethod,
                grounded
            });
            res.json({ ...result, grounded, citations });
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
        const docs = courseStore.listSummaries();
        ws.send(JSON.stringify({
            type: 'COURSE_DOCS_UPDATED',
            payload: {
                hasDocs: docs.length > 0,
                docs: localRole === 'professor' ? docs : []
            }
        }));
        broadcastPolicyToLocal(ws);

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
        clearPendingProxies();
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
        courseStore,
        policyStore,
        close
    };
}

module.exports = {
    createAppServer
};
