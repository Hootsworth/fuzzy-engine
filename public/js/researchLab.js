import { state } from './state.js';
import { el, clear } from './dom.js';
import { sendLocal } from './network.js';
import { EXPERIMENT_PRESETS, runExperimentManifest } from './experimentRunner.js';
import {
    generateResultsCsv,
    generateModelCardMarkdown,
    generateAuditBundleJson
} from './exporters.js';
import { toggleAiDrawer, submitAiPromptText } from './aiAssistant.js';

function downloadTextFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function drawResearchChart() {
    const canvas = document.getElementById('researchChartCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = canvas.parentElement.clientWidth || 500;
    canvas.height = canvas.parentElement.clientHeight || 190;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const report = state.lastExperimentReport;
    if (!report || !Array.isArray(report.summaryRows) || report.summaryRows.length === 0) {
        ctx.fillStyle = '#8b949e';
        ctx.font = '500 12px Inter, system-ui, sans-serif';
        ctx.fillText('Select a CARA preset and click "Run Benchmark Sweep" to plot Accuracy, Fairness DPD, and MIA AUC.', 20, canvas.height / 2);
        return;
    }

    const rows = report.summaryRows;
    const padLeft = 36;
    const padRight = 20;
    const padTop = 36;
    const padBottom = 34;
    const plotW = Math.max(canvas.width - padLeft - padRight, 40);
    const plotH = Math.max(canvas.height - padTop - padBottom, 40);
    const groupW = plotW / rows.length;
    const barW = Math.min(28, Math.max(10, groupW * 0.28));

    // Baseline grid lines at 0.5 and 1.0
    ctx.strokeStyle = 'rgba(61, 58, 57, 0.7)';
    ctx.lineWidth = 1;
    [0.5, 1.0].forEach((v) => {
        const y = padTop + (1 - v) * plotH;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();
    });

    rows.forEach((r, idx) => {
        const cx = padLeft + idx * groupW + groupW / 2;
        const acc = typeof r.finalAcc === 'number' ? Math.max(0, Math.min(1, r.finalAcc)) : 0;
        const accH = acc * plotH;
        const accY = padTop + plotH - accH;

        ctx.fillStyle = r.minorityRejectedRounds > 0 ? '#fbbf24' : '#00d992';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.fillRect(cx - barW - 2, accY, barW, accH);
        ctx.strokeRect(cx - barW - 2, accY, barW, accH);

        const secondaryVal = typeof r.dpd === 'number' ? r.dpd : (r.miaAuc ?? 0);
        const secH = Math.max(0, Math.min(1, secondaryVal)) * plotH;
        const secY = padTop + plotH - secH;
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(cx + 2, secY, barW, secH);
        ctx.strokeRect(cx + 2, secY, barW, secH);

        ctx.fillStyle = '#bdbdbd';
        ctx.font = '500 10px SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        const shortLabel = r.label.length > 13 ? `${r.label.slice(0, 12)}…` : r.label;
        ctx.fillText(shortLabel, cx, padTop + plotH + 16);
    });
}

function renderFindings(findings) {
    const box = document.getElementById('research-findings');
    if (!box) return;
    clear(box);

    if (!findings || findings.length === 0) {
        box.appendChild(el('div', { className: 'research-finding-item', textContent: 'Run a benchmark sweep to surface empirical findings.' }));
        return;
    }

    for (const f of findings) {
        box.appendChild(el('div', { className: 'research-finding-item', textContent: `• ${f}` }));
    }
}

function renderBenchmarkTable(report) {
    const container = document.getElementById('research-table-container');
    if (!container) return;
    clear(container);

    if (!report || !report.summaryRows?.length) {
        container.appendChild(el('div', { className: 'research-empty', textContent: 'No benchmark rows yet.' }));
        return;
    }

    const headers = ['Run', 'Method', 'Acc', 'Loss', 'DPD', 'EOD', 'Worst Node', 'ε', 'MIA AUC', 'Min Rejected'];
    const thead = el('thead', {}, [
        el('tr', {}, headers.map((h) => el('th', { textContent: h })))
    ]);

    const tbody = el('tbody', {}, report.summaryRows.map((r) => {
        const fmtAcc = typeof r.finalAcc === 'number' ? `${(r.finalAcc * 100).toFixed(1)}%` : 'N/A';
        const fmtWorst = typeof r.worstClientAcc === 'number' ? `${(r.worstClientAcc * 100).toFixed(1)}%` : 'N/A';
        return el('tr', {}, [
            el('td', { textContent: r.label }),
            el('td', { textContent: r.method }),
            el('td', { textContent: fmtAcc }),
            el('td', { textContent: String(r.finalLoss) }),
            el('td', { textContent: r.dpd ?? 'N/A' }),
            el('td', { textContent: r.eod ?? 'N/A' }),
            el('td', { textContent: fmtWorst }),
            el('td', { textContent: String(r.epsilon) }),
            el('td', { textContent: String(r.miaAuc) }),
            el('td', { textContent: `${r.minorityRejectedRounds} rd` })
        ]);
    }));

    container.appendChild(el('table', { className: 'research-table' }, [thead, tbody]));
}

export function renderAuditLedger() {
    const badge = document.getElementById('ledger-integrity-badge');
    const list = document.getElementById('ledger-entries-list');
    if (!list) return;
    clear(list);

    const { entries, verification } = state.auditLedger;
    if (badge) {
        if (!verification) {
            badge.textContent = 'Chain: Unchecked';
        } else if (verification.valid) {
            badge.textContent = `Chain Valid (${verification.count} entries)`;
        } else {
            badge.textContent = `Chain Broken @ #${verification.brokenIndex}`;
        }
    }

    if (!entries || entries.length === 0) {
        list.appendChild(el('div', { className: 'fl-update', textContent: 'No audit ledger entries recorded yet.' }));
        return;
    }

    const recent = entries.slice(-15).reverse();
    for (const entry of recent) {
        const hashShort = typeof entry.entryHash === 'string' ? entry.entryHash.slice(0, 12) : '';
        list.appendChild(
            el('div', { className: 'fl-update' }, [
                `#${entry.index} [${entry.type}] by ${entry.actor} — hash ${hashShort}…`,
                el('small', { textContent: `${entry.timestamp} | ${JSON.stringify(entry.data)}` })
            ])
        );
    }
}

export async function refreshAuditLedger() {
    if (!state.sessionToken) return;
    try {
        const res = await fetch('/api/audit-ledger', {
            headers: { 'X-Pixels-Token': state.sessionToken }
        });
        if (!res.ok) return;
        const data = await res.json();
        state.auditLedger = {
            entries: data.entries || [],
            verification: data.verification || null
        };
        renderAuditLedger();
    } catch {
        // Ignore transient offline error
    }
}

export function runSelectedBenchmark() {
    const presetKey = document.getElementById('research-preset-select')?.value || 'robustness_vs_fairness';
    const preset = EXPERIMENT_PRESETS[presetKey] || EXPERIMENT_PRESETS.robustness_vs_fairness;
    const rounds = parseInt(document.getElementById('research-rounds-input')?.value || String(preset.rounds), 10);
    const seed = parseInt(document.getElementById('research-seed-input')?.value || String(preset.seed), 10);

    const manifest = {
        ...JSON.parse(JSON.stringify(preset)),
        rounds: Number.isInteger(rounds) && rounds > 0 ? rounds : preset.rounds,
        seed: Number.isInteger(seed) ? seed : preset.seed
    };

    const statusChip = document.getElementById('research-status-chip');
    if (statusChip) statusChip.textContent = 'Running Sweep…';

    const report = runExperimentManifest(manifest);
    state.lastExperimentReport = report;

    if (statusChip) statusChip.textContent = `${report.summaryRows.length} Runs · Seed ${report.seed}`;
    const titleEl = document.getElementById('research-report-title');
    if (titleEl) titleEl.textContent = report.title;

    renderFindings(report.findings);
    renderBenchmarkTable(report);
    drawResearchChart();

    sendLocal({
        type: 'LOG_AUDIT',
        entry: {
            type: 'BENCHMARK_SWEEP',
            data: {
                id: report.id,
                datasetKey: report.datasetKey,
                rounds: report.rounds,
                seed: report.seed,
                runs: report.summaryRows.length
            }
        }
    });
    setTimeout(refreshAuditLedger, 100);
}

export function initResearchLab() {
    const presetSelect = document.getElementById('research-preset-select');
    const roundsInput = document.getElementById('research-rounds-input');
    const roundsVal = document.getElementById('research-val-rounds');
    const seedInput = document.getElementById('research-seed-input');

    presetSelect?.addEventListener('change', () => {
        const preset = EXPERIMENT_PRESETS[presetSelect.value];
        if (!preset) return;
        if (roundsInput && roundsVal) {
            roundsInput.value = String(preset.rounds);
            roundsVal.textContent = String(preset.rounds);
        }
        if (seedInput) seedInput.value = String(preset.seed);
    });

    roundsInput?.addEventListener('input', () => {
        if (roundsVal) roundsVal.textContent = roundsInput.value;
    });

    document.getElementById('runBenchmarkBtn')?.addEventListener('click', runSelectedBenchmark);
    document.getElementById('refreshLedgerBtn')?.addEventListener('click', refreshAuditLedger);

    document.getElementById('exportCsvBtn')?.addEventListener('click', () => {
        if (!state.lastExperimentReport) {
            runSelectedBenchmark();
        }
        const report = state.lastExperimentReport;
        const csv = generateResultsCsv(report);
        downloadTextFile(`${report.id}-seed${report.seed}.csv`, csv, 'text/csv;charset=utf-8');
    });

    document.getElementById('exportModelCardBtn')?.addEventListener('click', () => {
        const md = generateModelCardMarkdown({
            report: state.lastExperimentReport,
            activeState: {
                datasetKey: state.flDatasetKey,
                round: state.flModel.round,
                aggregator: state.flAggregator,
                skewProfile: state.flSkewProfile,
                accuracy: state.flModel.accuracy,
                loss: state.flModel.loss,
                privacy: state.flModel.privacy,
                mia: state.flModel.mia,
                fairness: state.flModel.fairness
            },
            ledgerVerification: state.auditLedger.verification
        });
        const name = state.lastExperimentReport
            ? `${state.lastExperimentReport.id}-model-card.md`
            : `pixels-fl-model-card.md`;
        downloadTextFile(name, md, 'text/markdown;charset=utf-8');
    });

    document.getElementById('exportBundleBtn')?.addEventListener('click', async () => {
        await refreshAuditLedger();
        const json = generateAuditBundleJson({
            report: state.lastExperimentReport,
            ledgerEntries: state.auditLedger.entries,
            ledgerVerification: state.auditLedger.verification
        });
        const name = state.lastExperimentReport
            ? `${state.lastExperimentReport.id}-audit-bundle.json`
            : 'pixels-audit-bundle.json';
        downloadTextFile(name, json, 'application/json;charset=utf-8');
    });

    document.getElementById('runGovernanceReviewBtn')?.addEventListener('click', () => {
        if (!state.lastExperimentReport) {
            runSelectedBenchmark();
        }
        const drawer = document.getElementById('ai-assistant-drawer');
        if (drawer && !drawer.classList.contains('open')) {
            toggleAiDrawer();
        }
        submitAiPromptText('Generate a Responsible AI governance review of our latest benchmark sweep (accuracy, fairness DPD/EOD, DP budget, MIA risk, and minority rejection).');
    });

    drawResearchChart();
    renderAuditLedger();
}
