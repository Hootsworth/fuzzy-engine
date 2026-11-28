function csvEscape(val) {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

export function generateResultsCsv(report) {
    const header = [
        'run_label',
        'dataset',
        'method',
        'dp_enabled',
        'noise_sigma',
        'clip_norm',
        'attacker_mode',
        'round',
        'eval_loss',
        'eval_accuracy',
        'dpd',
        'eod',
        'g0_acc',
        'g1_acc',
        'worst_client_acc',
        'epsilon',
        'mia_auc',
        'rejected_count',
        'minority_rejected'
    ];

    const lines = [header.join(',')];
    if (!report || !Array.isArray(report.summaryRows)) {
        return lines.join('\n');
    }

    for (const row of report.summaryRows) {
        const traj = report.trajectories?.[row.label] || [];
        traj.forEach((pt, idx) => {
            const isFinal = idx === traj.length - 1;
            const cells = [
                row.label,
                row.datasetKey,
                row.method,
                row.dpEnabled,
                row.noiseMultiplier,
                row.clipNorm,
                row.attackerMode,
                pt.round,
                pt.evalLoss,
                pt.evalAccuracy ?? '',
                pt.dpd ?? '',
                pt.eod ?? '',
                pt.g0Acc ?? '',
                pt.g1Acc ?? '',
                pt.worstClientAcc ?? '',
                pt.epsilon,
                isFinal ? row.miaAuc : '',
                pt.rejectedCount,
                pt.minorityRejected
            ];
            lines.push(cells.map(csvEscape).join(','));
        });
    }

    return lines.join('\n');
}

function fmtPct(v) {
    return typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : 'N/A';
}

export function generateModelCardMarkdown({ report = null, activeState = null, ledgerVerification = null }) {
    const now = new Date().toISOString();
    const lines = [];

    lines.push('# Responsible AI Model Card — Pixels CARA Research Lab');
    lines.push('');
    lines.push(`*Generated: ${now}*`);
    lines.push('');

    lines.push('## 1. Model & System Details');
    if (report) {
        lines.push(`- **Experiment ID**: \`${report.id}\``);
        lines.push(`- **Title**: ${report.title}`);
        lines.push(`- **Dataset Track**: \`${report.datasetKey}\``);
        lines.push(`- **Reproducibility Seed**: \`${report.seed}\` (${report.rounds} rounds × ${report.epochsPerRound} local epochs)`);
    } else if (activeState) {
        lines.push(`- **Active Dataset Track**: \`${activeState.datasetKey}\``);
        lines.push(`- **Global Round**: ${activeState.round}`);
        lines.push(`- **Aggregator**: \`${activeState.aggregator}\` | **Partition Skew**: \`${activeState.skewProfile}\``);
    } else {
        lines.push('- **System**: Pixels Decentralized Federated Learning & Edge-SLM Living Lab');
    }
    lines.push('- **Transport Integrity**: Ed25519 per-node signed mesh broadcasts with SHA-256 hash-chained local audit ledger.');
    lines.push('');

    lines.push('## 2. Quantitative Benchmark Evaluation');
    if (report && Array.isArray(report.summaryRows) && report.summaryRows.length > 0) {
        lines.push('| Run | Method | Attacker | Acc | Loss | DPD | EOD | Worst-Client | ε (δ=1e-5) | MIA AUC |');
        lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
        for (const r of report.summaryRows) {
            lines.push(
                `| ${r.label} | \`${r.method}\` | \`${r.attackerMode}\` | ${fmtPct(r.finalAcc)} | ${r.finalLoss} | ${r.dpd ?? 'N/A'} | ${r.eod ?? 'N/A'} | ${fmtPct(r.worstClientAcc)} | ${r.epsilon} | ${r.miaAuc} |`
            );
        }
    } else if (activeState) {
        lines.push(`- **Evaluation Accuracy**: ${fmtPct(activeState.accuracy)}`);
        lines.push(`- **Evaluation Loss**: ${activeState.loss ?? 'N/A'}`);
    } else {
        lines.push('_No benchmark sweep executed yet._');
    }
    lines.push('');

    lines.push('## 3. Privacy & Membership Inference Audit');
    if (report && report.summaryRows?.length) {
        for (const r of report.summaryRows) {
            lines.push(`- **${r.label}**: ε=${r.epsilon} (${r.privacyStatus}), MIA ROC-AUC=${r.miaAuc} (Risk: **${r.miaRisk}**)`);
        }
    } else if (activeState?.privacy) {
        lines.push(`- **Cumulative RDP Budget**: ε=${activeState.privacy.epsilon} at δ=${activeState.privacy.delta} (${activeState.privacy.status})`);
        if (activeState.mia) {
            lines.push(`- **MIA Audit**: ROC-AUC=${activeState.mia.aucRoc}, Attack Accuracy=${fmtPct(activeState.mia.miaAccuracy)}, Risk=**${activeState.mia.riskLevel}**`);
        }
    }
    lines.push('');

    lines.push('## 4. Fairness & Robustness Tradeoff Analysis');
    if (report?.findings?.length) {
        for (const f of report.findings) {
            lines.push(`- ${f}`);
        }
    } else if (activeState?.fairness) {
        lines.push(`- **Demographic Parity Difference (DPD)**: ${activeState.fairness.demographicParityDiff}`);
        lines.push(`- **Equalized Odds Difference (EOD)**: ${activeState.fairness.equalizedOddsDiff}`);
        lines.push(`- **Group 0 Accuracy**: ${fmtPct(activeState.fairness.group0.accuracy)} | **Group 1 Accuracy**: ${fmtPct(activeState.fairness.group1.accuracy)}`);
    } else {
        lines.push('- Run the `robustness_vs_fairness` sweep or evaluate the Credit Approval track for group fairness diagnostics.');
    }
    lines.push('');

    lines.push('## 5. Cryptographic Provenance & Audit Ledger');
    if (ledgerVerification) {
        lines.push(`- **Chain Integrity Verified**: ${ledgerVerification.valid ? 'YES (Valid)' : `NO (Broken at index ${ledgerVerification.brokenIndex})`}`);
        lines.push(`- **Recorded Entries**: ${ledgerVerification.count}`);
    } else {
        lines.push('- **Chain Integrity**: Available via local node `/api/audit-ledger` or exported JSON audit bundle.');
    }
    lines.push('');

    lines.push('## 6. Ethical Considerations & Limitations');
    lines.push('- Synthetic and canonical benchmark partitions (`credit_fairness`, `digits_mlp`, `churn`, `salary`) are designed for controlled laboratory measurement of privacy, Byzantine robustness, and demographic fairness tradeoffs.');
    lines.push('- Real institutional deployment requires domain-specific bias audits, TLS/Noise transport encryption across untrusted WAN links, and external legal/IRB review before processing sensitive human data.');
    lines.push('');

    return lines.join('\n');
}

export function generateAuditBundleJson({ report = null, ledgerEntries = [], ledgerVerification = null }) {
    return JSON.stringify({
        schemaVersion: '1.0',
        exportedAt: new Date().toISOString(),
        report,
        auditLedger: {
            verification: ledgerVerification,
            entries: ledgerEntries
        }
    }, null, 2);
}
