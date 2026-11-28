import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { EXPERIMENT_PRESETS, runExperimentManifest } from '../public/js/experimentRunner.js';
import {
    generateResultsCsv,
    generateModelCardMarkdown,
    generateAuditBundleJson
} from '../public/js/exporters.js';

test('runExperimentManifest is deterministic for identical seeds', () => {
    const manifest = {
        ...JSON.parse(JSON.stringify(EXPERIMENT_PRESETS.privacy_utility_tradeoff)),
        rounds: 2,
        runs: EXPERIMENT_PRESETS.privacy_utility_tradeoff.runs.slice(0, 3)
    };

    const r1 = runExperimentManifest(manifest);
    const r2 = runExperimentManifest(manifest);

    assert.deepEqual(r1.summaryRows, r2.summaryRows);
    assert.deepEqual(r1.trajectories, r2.trajectories);
    assert.deepEqual(r1.findings, r2.findings);
});

test('robustness_vs_fairness preset completes and Krum resists Byzantine poisoning', () => {
    const manifest = {
        ...JSON.parse(JSON.stringify(EXPERIMENT_PRESETS.robustness_vs_fairness)),
        rounds: 3
    };

    const report = runExperimentManifest(manifest);
    assert.equal(report.summaryRows.length, 7);
    assert.ok(report.findings.length >= 3);

    const fedavgPoison = report.summaryRows.find((r) => r.label === 'FedAvg + Poison');
    const krumPoison = report.summaryRows.find((r) => r.label === 'Krum + Poison');
    assert.ok(fedavgPoison && krumPoison);
    assert.ok(krumPoison.totalRejected > 0, 'Krum must reject non-selected clients');
    assert.ok(
        krumPoison.finalAcc > fedavgPoison.finalAcc,
        `Expected Krum (${krumPoison.finalAcc}) > FedAvg (${fedavgPoison.finalAcc}) under poisoning`
    );
});

test('privacy_utility_tradeoff preset tracks monotonic RDP epsilon and valid MIA AUC', () => {
    const manifest = {
        ...JSON.parse(JSON.stringify(EXPERIMENT_PRESETS.privacy_utility_tradeoff)),
        rounds: 2
    };

    const report = runExperimentManifest(manifest);
    assert.equal(report.summaryRows.length, 5);

    const baseline = report.summaryRows[0];
    const weakDp = report.summaryRows[1];
    const strictDp = report.summaryRows[4];

    assert.equal(baseline.epsilon, 0);
    assert.ok(weakDp.epsilon > strictDp.epsilon, 'Higher DP noise sigma must yield lower cumulative epsilon');

    for (const row of report.summaryRows) {
        assert.ok(Number.isFinite(row.miaAuc) && row.miaAuc >= 0 && row.miaAuc <= 1);
    }
});

test('Exporters generate valid CSV, Model Card Markdown, and Audit Bundle JSON', () => {
    const manifest = {
        ...JSON.parse(JSON.stringify(EXPERIMENT_PRESETS.privacy_utility_tradeoff)),
        rounds: 2,
        runs: EXPERIMENT_PRESETS.privacy_utility_tradeoff.runs.slice(0, 2)
    };
    const report = runExperimentManifest(manifest);

    const csv = generateResultsCsv(report);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 1 + 2 * 2); // header + (2 runs * 2 rounds)
    assert.ok(!csv.includes('NaN'));
    assert.ok(!csv.includes('undefined'));

    const md = generateModelCardMarkdown({
        report,
        ledgerVerification: { valid: true, count: 4, brokenIndex: null }
    });
    assert.ok(md.includes('# Responsible AI Model Card'));
    assert.ok(md.includes('## 2. Quantitative Benchmark Evaluation'));
    assert.ok(md.includes('No DP (Baseline)'));
    assert.ok(md.includes('YES (Valid)'));

    const bundleStr = generateAuditBundleJson({
        report,
        ledgerEntries: [{ index: 0, type: 'TEST' }],
        ledgerVerification: { valid: true, count: 1, brokenIndex: null }
    });
    const parsed = JSON.parse(bundleStr);
    assert.equal(parsed.schemaVersion, '1.0');
    assert.equal(parsed.report.summaryRows.length, 2);
    assert.equal(parsed.auditLedger.verification.valid, true);
});

test('Headless CLI runner writes CSV, Model Card, and JSON bundle cleanly', () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'pixels-bench-'));
    try {
        execFileSync(
            process.execPath,
            [
                'scripts/run-benchmark.mjs',
                '--preset', 'privacy_utility_tradeoff',
                '--rounds', '2',
                '--seed', '1234',
                '--out', tmpOut
            ],
            { cwd: path.resolve('.'), stdio: 'pipe' }
        );

        const files = fs.readdirSync(tmpOut);
        assert.ok(files.some((f) => f.endsWith('-results.csv')));
        assert.ok(files.some((f) => f.endsWith('-model-card.md')));
        assert.ok(files.some((f) => f.endsWith('-report.json')));

        for (const f of files) {
            const stat = fs.statSync(path.join(tmpOut, f));
            assert.ok(stat.size > 50, `Expected non-empty artifact ${f}`);
        }
    } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
    }
});
