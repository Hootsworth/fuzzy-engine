import { state } from './state.js';
import { el, renderFormattedText } from './dom.js';

export function buildSystemContext() {
    const parts = [
        `You are Pixels AI helping ${state.username || 'local'} (role: ${state.role}, active view: ${state.activeView}).`
    ];

    if (state.activeView === 'federated') {
        const m = state.flModel;
        parts.push(
            `Active Responsible FL Experiment:\n` +
            `- Dataset: ${state.flDatasetKey} (skew=${state.flSkewProfile}, nodeBehavior=${state.flAttackMode})\n` +
            `- Aggregator: ${state.flAggregator}, Global Round: ${m.round}\n` +
            `- Metrics: latestLoss=${m.loss}, evalAccuracy=${m.accuracy}\n` +
            `- Differential Privacy: epsilon=${m.privacy?.epsilon ?? 0} (delta=${m.privacy?.delta ?? 1e-5}, status=${m.privacy?.status})\n` +
            `- Group Fairness: ${m.fairness ? `DPD=${m.fairness.demographicParityDiff}, EOD=${m.fairness.equalizedOddsDiff}` : 'N/A for this dataset'}\n` +
            `- MIA Privacy Audit: ${m.mia ? `AUC=${m.mia.aucRoc}, Acc=${m.mia.miaAccuracy}, Risk=${m.mia.riskLevel}` : 'Not run yet'}\n` +
            `- Outliers Rejected: ${JSON.stringify(m.rejectedUsers || [])}\n` +
            `- Recent Client Diagnostics: ${JSON.stringify((m.lastDiagnostics || []).slice(0, 6))}\n` +
            `- Loss History Tail: ${JSON.stringify(m.lossHistory.slice(-10))}`
        );
    } else if (state.activeView === 'research' || state.lastExperimentReport) {
        const rep = state.lastExperimentReport;
        if (rep) {
            parts.push(
                `Latest CARA Benchmark Sweep (${rep.title}, dataset=${rep.datasetKey}, rounds=${rep.rounds}, seed=${rep.seed}):\n` +
                `Summary Rows: ${JSON.stringify(rep.summaryRows)}\n` +
                `Automated Findings: ${JSON.stringify(rep.findings)}`
            );
        }
    } else if (state.activeView === 'code') {
        const hostSnippet = (state.hostCodeBuffer || '').slice(0, 1500);
        const studentSnippet = (state.studentCodeBuffer || '').slice(0, 1500);
        parts.push(`Active Language: ${state.codeLanguage}\n\nHost Code Buffer:\n${hostSnippet}\n\nStudent Code Buffer:\n${studentSnippet}`);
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

export function generateOfflineAiResponse(prompt) {
    const p = prompt.toLowerCase();
    const m = state.flModel;
    if ((p.includes('governance') || p.includes('review') || p.includes('benchmark') || p.includes('sweep')) && state.lastExperimentReport) {
        const rep = state.lastExperimentReport;
        const lines = [
            `Governance Review — ${rep.title} (seed=${rep.seed}, rounds=${rep.rounds}):`,
            ''
        ];
        for (const f of rep.findings) {
            lines.push(`• ${f}`);
        }
        lines.push('');
        lines.push(`Ledger Entries Recorded: ${state.auditLedger?.entries?.length ?? 0}`);
        lines.push('Recommendation: Pair DP-SGD (ε ≤ 3.0) with Multi-Krum or Trimmed Mean when Byzantine threats exist, and monitor minority-group accuracy alongside global accuracy.');
        return lines.join('\n');
    }
    if (p.includes('fairness') || p.includes('dpd') || p.includes('eod')) {
        if (m.fairness) {
            return (
                `Group Fairness Audit (${state.flDatasetKey}, Round ${m.round}):\n` +
                `• Demographic Parity Diff (DPD): ${m.fairness.demographicParityDiff}\n` +
                `• Equalized Odds Diff (EOD): ${m.fairness.equalizedOddsDiff}\n` +
                `• Group 0 Acc: ${(m.fairness.group0.accuracy * 100).toFixed(1)}% (TPR ${m.fairness.group0.tpr})\n` +
                `• Group 1 Acc: ${(m.fairness.group1.accuracy * 100).toFixed(1)}% (TPR ${m.fairness.group1.tpr})\n\n` +
                'Tip: Under non-IID Minority-Heavy or Majority-Heavy skew, try comparing FedAvg vs FedProx vs Krum to measure minority accuracy impact.'
            );
        }
        return 'Select the Credit dataset and run a training or 5-Node Cohort round to compute Demographic Parity & Equalized Odds gaps.';
    }
    if (p.includes('krum') || p.includes('byzantine') || p.includes('fedavg')) {
        return (
            `Aggregator "${state.flAggregator}" vs Byzantine Poisoning:\n` +
            `• FedAvg computes a sample-weighted mean, so a single sign-flip or scaled poisoner pulls the global weights away from the honest manifold.\n` +
            `• Krum scores each peer by sum of squared distances to its closest (n - f - 2) neighbors, dropping outliers.\n` +
            `• Current Round ${m.round} rejected peers: ${JSON.stringify(m.rejectedUsers || [])}`
        );
    }
    if (p.includes('dp') || p.includes('privacy') || p.includes('mia') || p.includes('epsilon')) {
        return (
            `Privacy Audit Summary:\n` +
            `• Cumulative RDP Budget: ε = ${m.privacy?.epsilon ?? 0} at δ = ${m.privacy?.delta ?? 1e-5} (${m.privacy?.status || 'Idle'})\n` +
            `• Latest MIA Audit: ${m.mia ? `AUC = ${m.mia.aucRoc}, Acc = ${(m.mia.miaAccuracy * 100).toFixed(1)}%, Risk = ${m.mia.riskLevel}` : 'Not run yet — click "MIA Audit"'}`
        );
    }
    if (p.includes('loss') || p.includes('debug')) {
        return (
            'Diagnosing FL convergence:\n' +
            `• Current latest loss: ${m.loss ?? 'not trained yet'} | Accuracy: ${m.accuracy !== null ? `${(m.accuracy * 100).toFixed(1)}%` : 'N/A'}\n` +
            '1. Keep learning rate ≤ 0.025 for Salary linear regression.\n' +
            '2. For Credit/Digits MLPs, use 5–10 local epochs per round.\n' +
            '3. Check if an aggressive Byzantine behavior (sign_flip / gaussian_poison) is active.'
        );
    }
    return `[Built-in Offline Backup]: Processed "${prompt}" for active view "${state.activeView}". Paste any OpenAI, Gemini, or Meta API key in Settings (or on Sign-In) for automatic model routing.`;
}

export function updateAiModeLabels(detected) {
    const labelText = detected?.modelLabel
        ? `Auto Model: ${detected.modelLabel}`
        : 'Auto Model: Local Backup';

    const drawerLabel = document.getElementById('ai-mode-label');
    if (drawerLabel) drawerLabel.textContent = labelText;

    const workspacePill = document.getElementById('pixels-ai-model-pill');
    if (workspacePill) workspacePill.textContent = labelText;

    const settingsBadge = document.getElementById('ai-detected-badge');
    if (settingsBadge) {
        settingsBadge.textContent = detected?.message || labelText;
    }

    const loginBadge = document.getElementById('login-ai-badge');
    if (loginBadge) {
        loginBadge.textContent = detected?.message || labelText;
    }
}

export async function syncAiDetectionBadge(apiKey = state.aiApiKey) {
    if (!state.sessionToken) {
        const hasKey = Boolean(typeof apiKey === 'string' && apiKey.trim());
        updateAiModeLabels({
            modelLabel: hasKey ? 'Auto-Detect Pending' : 'Local Backup (No API Key)',
            message: hasKey
                ? 'API key ready; provider & model will auto-detect.'
                : 'No API key set. Automatic local/offline backup active.'
        });
        return;
    }

    try {
        const res = await fetch('/api/ai/detect', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': state.sessionToken
            },
            body: JSON.stringify({ apiKey, verify: false })
        });
        if (!res.ok) return;
        const data = await res.json();
        state.aiDetected = data;
        updateAiModeLabels(data);
    } catch {
        // Ignore transient detection error
    }
}

export function toggleAiDrawer() {
    document.getElementById('ai-assistant-drawer')?.classList.toggle('open');
}

export async function submitAiPromptText(text) {
    const clean = text.trim();
    if (!clean) return;

    appendAiMessage(clean, 'user');
    const loadingNode = appendAiMessage('Auto-detecting AI model & generating...', 'assistant');
    const offlineText = generateOfflineAiResponse(clean);

    try {
        const res = await fetch('/api/ai/generate', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': state.sessionToken
            },
            body: JSON.stringify({
                apiKey: state.aiApiKey,
                system: buildSystemContext(),
                prompt: clean,
                offlineFallbackText: offlineText
            })
        });
        const data = await res.json();
        loadingNode?.remove();

        if (!res.ok) {
            appendAiMessage(`[Backup Fallback]:\n${offlineText}`, 'assistant');
            return;
        }

        if (data.modelLabel) {
            state.aiDetected = {
                provider: data.provider,
                modelLabel: data.modelLabel,
                modelId: data.modelId,
                detectionMethod: data.detectionMethod
            };
            updateAiModeLabels({
                modelLabel: data.modelLabel,
                message: `Active: ${data.modelLabel}`
            });
        }

        const output = data.warning
            ? `[${data.warning}]\n\n${data.response}`
            : (data.response || offlineText);
        appendAiMessage(output, 'assistant');
    } catch {
        loadingNode?.remove();
        appendAiMessage(`[Backup Fallback]:\n${offlineText}`, 'assistant');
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

    syncAiDetectionBadge(state.aiApiKey);
}
