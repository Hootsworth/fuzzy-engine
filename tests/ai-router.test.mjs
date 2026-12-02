import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    PROVIDERS,
    detectProviderFromKey,
    generateWithAutoDetect,
    verifyApiKey
} = require('../src/server/aiRouter.js');
const { createAppServer } = require('../src/server/httpServer.js');

test('detectProviderFromKey maps OpenAI, Gemini, and Meta keys to exact required models', () => {
    const oai = detectProviderFromKey('sk-proj-1234567890abcdef');
    assert.equal(oai.detected, true);
    assert.equal(oai.provider, 'openai');
    assert.equal(oai.modelLabel, 'GPT 5.4 nano');
    assert.equal(oai.modelId, 'gpt-5.4-nano');

    const gem = detectProviderFromKey('AIzaSyD1234567890abcdef');
    assert.equal(gem.detected, true);
    assert.equal(gem.provider, 'gemini');
    assert.equal(gem.modelLabel, 'Gemini 3.8 flash');
    assert.equal(gem.modelId, 'gemini-3.8-flash');

    for (const metaKey of ['LLM|1234567890abcdef', 'META-1234567890abcdef', 'EAAB1234567890abcdef']) {
        const meta = detectProviderFromKey(metaKey);
        assert.equal(meta.detected, true);
        assert.equal(meta.provider, 'meta');
        assert.equal(meta.modelLabel, 'Meta spark 1.3 spark contributor');
        assert.equal(meta.modelId, 'meta-spark-1.3-spark-contributor');
    }

    const unknown = detectProviderFromKey('custom-unrecognized-key-999');
    assert.equal(unknown.hasKey, true);
    assert.equal(unknown.detected, false);
    assert.deepEqual(unknown.fallbackOrder, ['openai', 'gemini', 'meta']);
});

test('generateWithAutoDetect routes to exact provider model and probes backups if unknown', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
        calls.push({ url, body: JSON.parse(opts.body || '{}'), headers: opts.headers });

        if (url === PROVIDERS.openai.endpoint) {
            if (opts.headers.Authorization === 'Bearer sk-proj-validkey12345') {
                return {
                    ok: true,
                    json: async () => ({ choices: [{ message: { content: 'OpenAI OK' } }] })
                };
            }
            return { ok: false, status: 401 };
        }

        if (url === PROVIDERS.gemini.endpoint) {
            if (
                opts.headers['x-goog-api-key'] === 'AIzaSyValidGeminiKey12345' ||
                opts.headers['x-goog-api-key'] === 'mystery-key-for-gemini'
            ) {
                return {
                    ok: true,
                    json: async () => ({ candidates: [{ content: { parts: [{ text: 'Gemini OK' }] } }] })
                };
            }
            return { ok: false, status: 403 };
        }

        if (url === PROVIDERS.meta.endpoint) {
            return {
                ok: true,
                json: async () => ({ choices: [{ message: { content: 'Meta OK' } }] })
            };
        }

        throw new Error('offline');
    };

    const rOpenAi = await generateWithAutoDetect({
        apiKey: 'sk-proj-validkey12345',
        prompt: 'hello',
        fetchImpl: mockFetch,
        allowEnvFallback: false
    });
    assert.equal(rOpenAi.modelLabel, 'GPT 5.4 nano');
    assert.equal(rOpenAi.detectionMethod, 'prefix');
    assert.equal(calls[0].body.model, 'gpt-5.4-nano');

    const rGem = await generateWithAutoDetect({
        apiKey: 'AIzaSyValidGeminiKey12345',
        prompt: 'hello',
        fetchImpl: mockFetch,
        allowEnvFallback: false
    });
    assert.equal(rGem.modelLabel, 'Gemini 3.8 flash');
    assert.equal(rGem.detectionMethod, 'prefix');

    const rMeta = await generateWithAutoDetect({
        apiKey: 'LLM|validmetakey12345',
        prompt: 'hello',
        fetchImpl: mockFetch,
        allowEnvFallback: false
    });
    assert.equal(rMeta.modelLabel, 'Meta spark 1.3 spark contributor');
    assert.equal(calls[calls.length - 1].body.model, 'meta-spark-1.3-spark-contributor');

    // Unrecognized key fails OpenAI (401) -> automatically probes Gemini backup and succeeds
    const rProbe = await generateWithAutoDetect({
        apiKey: 'mystery-key-for-gemini',
        prompt: 'hello',
        fetchImpl: mockFetch,
        allowEnvFallback: false
    });
    assert.equal(rProbe.ok, true);
    assert.equal(rProbe.provider, 'gemini');
    assert.equal(rProbe.modelLabel, 'Gemini 3.8 flash');
    assert.equal(rProbe.detectionMethod, 'probe-backup');
});

test('generateWithAutoDetect falls back gracefully to built-in offline backup when all providers fail', async () => {
    const failingFetch = async () => {
        throw new Error('network down');
    };

    const res = await generateWithAutoDetect({
        apiKey: 'sk-proj-unreachable12345',
        prompt: 'Explain FedAvg',
        offlineFallbackText: 'Offline FedAvg summary',
        fetchImpl: failingFetch,
        allowEnvFallback: false
    });
    assert.equal(res.ok, true);
    assert.equal(res.provider, 'offline');
    assert.equal(res.detectionMethod, 'offline-fallback');
    assert.equal(res.response, 'Offline FedAvg summary');
    assert.ok(typeof res.warning === 'string' && res.warning.length > 0);
});

test('HTTP /api/ai/detect and /api/ai/generate require auth and never leak raw API keys', async () => {
    const node = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1' });
    try {
        const base = `http://127.0.0.1:${node.port}`;
        const secretKey = 'AIzaSySecretKeyNeverLeak12345';

        const unauth = await fetch(`${base}/api/ai/detect`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ apiKey: secretKey })
        });
        assert.equal(unauth.status, 403);

        const detectRes = await fetch(`${base}/api/ai/detect`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({ apiKey: secretKey, verify: false })
        });
        assert.equal(detectRes.status, 200);
        const detectText = await detectRes.text();
        assert.ok(!detectText.includes(secretKey), 'Raw API key must never be echoed');
        const detectJson = JSON.parse(detectText);
        assert.equal(detectJson.provider, 'gemini');
        assert.equal(detectJson.modelLabel, 'Gemini 3.8 flash');

        const genRes = await fetch(`${base}/api/ai/generate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({
                apiKey: '',
                prompt: 'Summarize fairness gap',
                offlineFallbackText: 'Fallback fairness explanation'
            })
        });
        assert.equal(genRes.status, 200);
        const genJson = await genRes.json();
        assert.equal(genJson.ok, true);
        assert.ok(genJson.response.length > 0);
    } finally {
        await node.close();
    }
});

test('generateWithAutoDetect excludes Gemini thought parts and warns on token truncation', async () => {
    const gemMockFetch = async () => ({
        ok: true,
        json: async () => ({
            candidates: [
                {
                    finishReason: 'MAX_TOKENS',
                    content: {
                        parts: [
                            { thought: true, text: 'internal hidden chain of thought' },
                            { text: 'Visible answer text.' }
                        ]
                    }
                }
            ]
        })
    });

    const gemRes = await generateWithAutoDetect({
        apiKey: 'AIzaSyTestGemKey123456',
        prompt: 'Explain attention',
        maxTokens: 2048,
        fetchImpl: gemMockFetch,
        allowEnvFallback: false
    });
    assert.equal(gemRes.response, 'Visible answer text.');
    assert.equal(gemRes.truncated, true);
    assert.ok(gemRes.warning.includes('Max output tokens'));

    const oaiMockFetch = async () => ({
        ok: true,
        json: async () => ({
            choices: [
                {
                    finish_reason: 'length',
                    message: { content: 'Partial GPT reply.' }
                }
            ]
        })
    });
    const oaiRes = await generateWithAutoDetect({
        apiKey: 'sk-proj-testkey123456',
        prompt: 'Explain attention',
        fetchImpl: oaiMockFetch,
        allowEnvFallback: false
    });
    assert.equal(oaiRes.response, 'Partial GPT reply.');
    assert.equal(oaiRes.truncated, true);
    assert.ok(oaiRes.warning.includes('Max output tokens'));
});
