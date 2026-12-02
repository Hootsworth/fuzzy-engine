const PROVIDERS = {
    openai: {
        id: 'openai',
        label: 'OpenAI',
        modelLabel: 'GPT 5.4 nano',
        modelId: 'gpt-5.4-nano',
        endpoint: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1/chat/completions'
    },
    gemini: {
        id: 'gemini',
        label: 'Gemini',
        modelLabel: 'Gemini 3.8 flash',
        modelId: 'gemini-3.8-flash',
        endpoint: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent'
    },
    meta: {
        id: 'meta',
        label: 'Meta',
        modelLabel: 'Meta spark 1.3 spark contributor',
        modelId: 'meta-spark-1.3-spark-contributor',
        endpoint: process.env.META_AI_BASE_URL || 'https://api.llama.com/compat/v1/chat/completions'
    }
};

const ALL_PROVIDER_IDS = ['openai', 'gemini', 'meta'];

function resolveApiKey(rawKey, allowEnvFallback = true) {
    if (typeof rawKey === 'string' && rawKey.trim()) {
        return { key: rawKey.trim(), source: 'user' };
    }
    if (!allowEnvFallback) {
        return { key: '', source: 'none' };
    }
    if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim()) {
        return { key: process.env.OPENAI_API_KEY.trim(), source: 'env' };
    }
    if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) {
        return { key: process.env.GEMINI_API_KEY.trim(), source: 'env' };
    }
    if (process.env.META_API_KEY && process.env.META_API_KEY.trim()) {
        return { key: process.env.META_API_KEY.trim(), source: 'env' };
    }
    return { key: '', source: 'none' };
}

function detectProviderFromKey(rawKey) {
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!key) {
        return {
            hasKey: false,
            detected: false,
            provider: null,
            providerLabel: 'Local Backup',
            modelLabel: 'Local Backup (No API Key)',
            modelId: null,
            fallbackOrder: ALL_PROVIDER_IDS.slice()
        };
    }

    if (/^AIza[0-9A-Za-z_-]{10,}/.test(key)) {
        const cfg = PROVIDERS.gemini;
        return {
            hasKey: true,
            detected: true,
            provider: cfg.id,
            providerLabel: cfg.label,
            modelLabel: cfg.modelLabel,
            modelId: cfg.modelId,
            fallbackOrder: ['gemini', 'openai', 'meta']
        };
    }

    if (/^sk-(?!ant-)(proj-|svcacct-|admin-)?[0-9A-Za-z_-]{10,}/.test(key)) {
        const cfg = PROVIDERS.openai;
        return {
            hasKey: true,
            detected: true,
            provider: cfg.id,
            providerLabel: cfg.label,
            modelLabel: cfg.modelLabel,
            modelId: cfg.modelId,
            fallbackOrder: ['openai', 'gemini', 'meta']
        };
    }

    if (/^(LLM\||META-|meta[_-]|EAA[0-9A-Za-z]|LA-)/.test(key)) {
        const cfg = PROVIDERS.meta;
        return {
            hasKey: true,
            detected: true,
            provider: cfg.id,
            providerLabel: cfg.label,
            modelLabel: cfg.modelLabel,
            modelId: cfg.modelId,
            fallbackOrder: ['meta', 'openai', 'gemini']
        };
    }

    return {
        hasKey: true,
        detected: false,
        provider: null,
        providerLabel: 'Auto-Detect',
        modelLabel: 'Auto-Detect (Backup Probe)',
        modelId: null,
        fallbackOrder: ALL_PROVIDER_IDS.slice()
    };
}

function extractOpenAiContent(data) {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
        return content
            .map((part) => (typeof part?.text === 'string' ? part.text : ''))
            .join('')
            .trim();
    }
    return '';
}

async function callOpenAiCompatible(cfg, apiKey, { prompt, system, maxTokens }, fetchImpl) {
    const messages = [];
    if (typeof system === 'string' && system.trim()) {
        messages.push({ role: 'system', content: system.trim() });
    }
    messages.push({ role: 'user', content: prompt });

    const reqBody = {
        model: cfg.modelId,
        messages,
        temperature: 0.4
    };
    if (Number.isInteger(maxTokens) && maxTokens > 0) {
        reqBody.max_tokens = maxTokens;
    }

    const res = await fetchImpl(cfg.endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(25000)
    });

    if (!res.ok) {
        throw new Error(`${cfg.label} HTTP ${res.status}`);
    }
    const data = await res.json();
    const text = extractOpenAiContent(data);
    if (!text) {
        throw new Error(`${cfg.label} returned empty response`);
    }
    const finishReason = data?.choices?.[0]?.finish_reason;
    return {
        text,
        truncated: finishReason === 'length'
    };
}

async function callGemini(cfg, apiKey, { prompt, system, maxTokens }, fetchImpl) {
    const body = {
        contents: [
            {
                role: 'user',
                parts: [{ text: prompt }]
            }
        ]
    };
    if (typeof system === 'string' && system.trim()) {
        body.systemInstruction = {
            parts: [{ text: system.trim() }]
        };
    }
    if (Number.isInteger(maxTokens) && maxTokens > 0) {
        body.generationConfig = { maxOutputTokens: maxTokens };
    }

    const res = await fetchImpl(cfg.endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(25000)
    });

    if (!res.ok) {
        throw new Error(`Gemini HTTP ${res.status}`);
    }
    const data = await res.json();
    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts;
    const text = Array.isArray(parts)
        ? parts.filter((p) => !p?.thought && typeof p?.text === 'string').map((p) => p.text).join('').trim()
        : '';
    if (!text) {
        throw new Error('Gemini returned empty response');
    }
    return {
        text,
        truncated: candidate?.finishReason === 'MAX_TOKENS'
    };
}

async function callProvider(providerId, apiKey, payload, fetchImpl) {
    const cfg = PROVIDERS[providerId];
    if (!cfg) throw new Error(`Unknown provider: ${providerId}`);
    if (providerId === 'gemini') {
        return callGemini(cfg, apiKey, payload, fetchImpl);
    }
    return callOpenAiCompatible(cfg, apiKey, payload, fetchImpl);
}

async function tryLocalOllamaBackup({ prompt, system, ollamaHost = 'http://localhost:11434' }, fetchImpl) {
    const base = ollamaHost.replace(/\/$/, '');
    let chosenModel = 'qwen2.5-coder:latest';

    try {
        const tagsRes = await fetchImpl(`${base}/api/tags`, {
            method: 'GET',
            signal: AbortSignal.timeout(1500)
        });
        if (tagsRes.ok) {
            const tagsData = await tagsRes.json();
            const first = tagsData?.models?.[0]?.name;
            if (typeof first === 'string' && first.trim()) {
                chosenModel = first.trim();
            }
        }
    } catch {
        // Proceed with default model name if /api/tags is unavailable
    }

    const genRes = await fetchImpl(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: chosenModel,
            prompt,
            ...(system ? { system } : {}),
            stream: false
        }),
        signal: AbortSignal.timeout(4000)
    });

    if (!genRes.ok) {
        throw new Error(`Local Ollama HTTP ${genRes.status}`);
    }
    const genData = await genRes.json();
    const text = typeof genData?.response === 'string' ? genData.response.trim() : '';
    if (!text) {
        throw new Error('Local Ollama returned empty response');
    }
    return { text, modelId: chosenModel };
}

function buildServerOfflineReply(prompt) {
    return `[Built-in Offline Backup]: Processed "${String(prompt || '').slice(0, 120)}". Add an OpenAI, Gemini, or Meta API key (auto-detected) or run local Ollama for live LLM inference.`;
}

async function generateWithAutoDetect({
    apiKey,
    prompt,
    system = '',
    maxTokens,
    offlineFallbackText = '',
    fetchImpl = fetch,
    ollamaHost = 'http://localhost:11434',
    allowEnvFallback = true
} = {}) {
    const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
    if (!cleanPrompt) {
        throw new Error('Prompt must be a non-empty string.');
    }

    const { key } = resolveApiKey(apiKey, allowEnvFallback);
    const detection = detectProviderFromKey(key);
    const errors = [];

    if (key) {
        for (let i = 0; i < detection.fallbackOrder.length; i++) {
            const providerId = detection.fallbackOrder[i];
            const cfg = PROVIDERS[providerId];
            try {
                const callRes = await callProvider(providerId, key, { prompt: cleanPrompt, system, maxTokens }, fetchImpl);
                const detectionMethod = detection.detected && i === 0 ? 'prefix' : 'probe-backup';
                return {
                    ok: true,
                    response: callRes.text,
                    truncated: Boolean(callRes.truncated),
                    warning: callRes.truncated
                        ? 'Response hit the max output token limit. Increase "Max output tokens" in Settings if needed.'
                        : undefined,
                    provider: cfg.id,
                    providerLabel: cfg.label,
                    modelLabel: cfg.modelLabel,
                    modelId: cfg.modelId,
                    detectionMethod
                };
            } catch (err) {
                errors.push(`${cfg.label}: ${err.message}`);
            }
        }
    }

    try {
        const local = await tryLocalOllamaBackup({ prompt: cleanPrompt, system, ollamaHost }, fetchImpl);
        return {
            ok: true,
            response: local.text,
            provider: 'ollama',
            providerLabel: 'Ollama Local',
            modelLabel: `Local Ollama (${local.modelId})`,
            modelId: local.modelId,
            detectionMethod: 'local-fallback',
            warning: errors.length > 0 ? `Cloud backup triggered (${errors[0]}). Answered via local Ollama.` : undefined
        };
    } catch (err) {
        errors.push(`Ollama: ${err.message}`);
    }

    return {
        ok: true,
        response: (typeof offlineFallbackText === 'string' && offlineFallbackText.trim())
            ? offlineFallbackText.trim()
            : buildServerOfflineReply(cleanPrompt),
        provider: 'offline',
        providerLabel: 'Offline Backup',
        modelLabel: 'Built-in Offline Backup',
        modelId: 'offline-slm',
        detectionMethod: 'offline-fallback',
        warning: key ? `Cloud providers unreachable (${errors[0] || 'no response'}). Answered via built-in offline backup.` : undefined
    };
}

async function verifyApiKey({
    apiKey,
    verify = false,
    fetchImpl = fetch,
    allowEnvFallback = true
} = {}) {
    const { key } = resolveApiKey(apiKey, allowEnvFallback);
    const detection = detectProviderFromKey(key);

    if (!key) {
        return {
            ok: true,
            ...detection,
            detectionMethod: 'offline-fallback',
            message: 'No API key set. Using automatic local/offline backup.'
        };
    }

    if (!verify) {
        return {
            ok: true,
            ...detection,
            detectionMethod: detection.detected ? 'prefix' : 'probe-backup',
            message: detection.detected
                ? `Detected ${detection.providerLabel} -> ${detection.modelLabel}`
                : 'Key prefix unrecognized; will auto-probe OpenAI, Gemini, and Meta backups.'
        };
    }

    for (let i = 0; i < detection.fallbackOrder.length; i++) {
        const providerId = detection.fallbackOrder[i];
        const cfg = PROVIDERS[providerId];
        try {
            await callProvider(providerId, key, { prompt: 'Reply with OK.', system: '' }, fetchImpl);
            return {
                ok: true,
                hasKey: true,
                detected: true,
                provider: cfg.id,
                providerLabel: cfg.label,
                modelLabel: cfg.modelLabel,
                modelId: cfg.modelId,
                detectionMethod: detection.detected && i === 0 ? 'prefix' : 'probe-backup',
                message: `Verified ${cfg.label} (${cfg.modelLabel}).`
            };
        } catch {
            // Continue probing backup providers
        }
    }

    return {
        ok: false,
        ...detection,
        detectionMethod: 'offline-fallback',
        message: 'Could not reach OpenAI, Gemini, or Meta with this key. Local/offline backup remains active.'
    };
}

module.exports = {
    PROVIDERS,
    detectProviderFromKey,
    generateWithAutoDetect,
    verifyApiKey
};
