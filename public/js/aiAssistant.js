import { state } from './state.js';
import { el, renderFormattedText } from './dom.js';

function buildSystemContext() {
    const parts = [
        `You are the local SLM research assistant inside Pixels (user: ${state.username || 'local'}, role: ${state.role}, active tab: ${state.activeView}).`
    ];

    if (state.activeView === 'federated') {
        parts.push(
            `Active FL Experiment: dataset=${state.flDatasetKey}, round=${state.flModel.round}, ` +
            `params=${JSON.stringify(state.flModel.params)}, latestLoss=${state.flModel.loss}, ` +
            `queuedClientUpdates=${Object.keys(state.flClientUpdates).length}, ` +
            `lossHistoryTail=${JSON.stringify(state.flModel.lossHistory.slice(-10))}.`
        );
    } else if (state.activeView === 'code') {
        const hostSnippet = (state.hostCodeBuffer || '').slice(0, 1500);
        const studentSnippet = (state.studentCodeBuffer || '').slice(0, 1500);
        parts.push(`Host Code Buffer:\n${hostSnippet}\n\nStudent Code Buffer:\n${studentSnippet}`);
    }

    return parts.join('\n\n');
}

function appendAiMessage(msgText, sender) {
    const body = document.getElementById('ai-chat-body');
    if (!body) return null;

    const div = el('div', { className: `ai-msg ${sender}` });
    renderFormattedText(div, msgText);
    body.appendChild(div);
    body.scrollTop = body.scrollHeight;
    return div;
}

function generateOfflineAiResponse(prompt) {
    const p = prompt.toLowerCase();
    if (p.includes('fedavg') || p.includes('federated')) {
        return (
            'Federated Averaging (FedAvg) aggregates client updates weighted by sample count:\n\n' +
            '  w_global = Σ (n_i / N) · w_i\n\n' +
            `Current Round: ${state.flModel.round} | Dataset: ${state.flDatasetKey} | Params: ${JSON.stringify(state.flModel.params)}\n\n` +
            'Workflow:\n1. Nodes train locally on private samples.\n2. Nodes broadcast parameter updates (not raw data).\n3. Professor/Host runs FedAvg and broadcasts Round R+1.'
        );
    }
    if (p.includes('loss') || p.includes('debug')) {
        return (
            'Diagnosing FL loss convergence:\n' +
            `• Current latest loss: ${state.flModel.loss ?? 'not trained yet'}\n` +
            '1. Keep learning rate ≤ 0.025 for unnormalized Salary regression.\n' +
            '2. Use 5–10 local epochs per communication round.\n' +
            '3. Toggle Clipped Noise off while verifying baseline convergence.'
        );
    }
    if (p.includes('code') || p.includes('snippet') || p.includes('js')) {
        return (
            'Lightweight JS linear regression gradient step:\n\n' +
            '```javascript\n' +
            'function trainStep(samples, w, b, lr = 0.01) {\n' +
            '  let dw = 0, db = 0;\n' +
            '  for (const s of samples) {\n' +
            '    const err = (w * s.x + b) - s.y;\n' +
            '    dw += (2 / samples.length) * err * s.x;\n' +
            '    db += (2 / samples.length) * err;\n' +
            '  }\n' +
            '  return { w: w - lr * dw, b: b - lr * db };\n' +
            '}\n' +
            '```'
        );
    }
    return `[Built-in Offline SLM]: Processed "${prompt}" for active view "${state.activeView}". Switch to Ollama Local in Settings ⚙️ for full local LLM inference at ${state.ollamaHost}.`;
}

export function toggleAiDrawer() {
    document.getElementById('ai-assistant-drawer')?.classList.toggle('open');
}

export async function submitAiPromptText(text) {
    const clean = text.trim();
    if (!clean) return;

    appendAiMessage(clean, 'user');

    if (state.slmMode === 'ollama') {
        const loadingNode = appendAiMessage('Querying local Ollama model...', 'assistant');
        try {
            const res = await fetch('/api/ollama/generate', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Pixels-Token': state.sessionToken
                },
                body: JSON.stringify({
                    host: state.ollamaHost,
                    model: state.ollamaModel,
                    system: buildSystemContext(),
                    prompt: clean
                })
            });
            const data = await res.json();
            loadingNode?.remove();

            if (!res.ok || data.error) {
                appendAiMessage(
                    `⚠️ Ollama unavailable: ${data.error || res.statusText}\n\n[Offline SLM Fallback]:\n${generateOfflineAiResponse(clean)}`,
                    'assistant'
                );
            } else {
                appendAiMessage(data.response || 'No response string from Ollama.', 'assistant');
            }
        } catch (err) {
            loadingNode?.remove();
            appendAiMessage(
                `⚠️ Ollama Error: ${err.message}\n\n[Offline SLM Fallback]:\n${generateOfflineAiResponse(clean)}`,
                'assistant'
            );
        }
    } else {
        appendAiMessage(generateOfflineAiResponse(clean), 'assistant');
    }
}

export function initAiAssistant() {
    document.querySelectorAll('[data-toggle-ai]').forEach((btn) => {
        btn.addEventListener('click', toggleAiDrawer);
    });
    document.getElementById('closeAiDrawerBtn')?.addEventListener('click', toggleAiDrawer);

    document.querySelectorAll('.ai-chip[data-ai-prompt]').forEach((chip) => {
        chip.addEventListener('click', () => {
            submitAiPromptText(chip.dataset.aiPrompt || '');
        });
    });

    const form = document.getElementById('aiPromptForm');
    if (form) {
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const input = document.getElementById('aiPromptInput');
            if (!input) return;
            const text = input.value;
            input.value = '';
            submitAiPromptText(text);
        });
    }
}
