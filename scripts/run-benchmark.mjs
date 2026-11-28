#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { EXPERIMENT_PRESETS, runExperimentManifest } from '../public/js/experimentRunner.js';
import {
    generateResultsCsv,
    generateModelCardMarkdown,
    generateAuditBundleJson
} from '../public/js/exporters.js';

function parseArgs(argv) {
    const opts = {
        preset: 'robustness_vs_fairness',
        manifest: null,
        rounds: null,
        seed: null,
        out: 'results'
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--preset' && argv[i + 1]) opts.preset = argv[++i];
        else if (arg === '--manifest' && argv[i + 1]) opts.manifest = argv[++i];
        else if (arg === '--rounds' && argv[i + 1]) opts.rounds = Number(argv[++i]);
        else if (arg === '--seed' && argv[i + 1]) opts.seed = Number(argv[++i]);
        else if (arg === '--out' && argv[i + 1]) opts.out = argv[++i];
    }
    return opts;
}

function main() {
    const opts = parseArgs(process.argv.slice(2));
    let manifest;

    if (opts.manifest) {
        const raw = fs.readFileSync(path.resolve(process.cwd(), opts.manifest), 'utf8');
        manifest = JSON.parse(raw);
    } else {
        const preset = EXPERIMENT_PRESETS[opts.preset];
        if (!preset) {
            console.error(`Unknown preset "${opts.preset}". Available: ${Object.keys(EXPERIMENT_PRESETS).join(', ')}`);
            process.exit(1);
        }
        manifest = JSON.parse(JSON.stringify(preset));
    }

    if (Number.isInteger(opts.rounds) && opts.rounds > 0) manifest.rounds = opts.rounds;
    if (Number.isInteger(opts.seed)) manifest.seed = opts.seed;

    console.log(`Running CARA Benchmark: ${manifest.title} (rounds=${manifest.rounds}, seed=${manifest.seed})`);
    const report = runExperimentManifest(manifest);

    console.table(report.summaryRows.map((r) => ({
        Run: r.label,
        Method: r.method,
        Acc: r.finalAcc !== null ? `${(r.finalAcc * 100).toFixed(1)}%` : 'N/A',
        Loss: r.finalLoss,
        DPD: r.dpd ?? 'N/A',
        EOD: r.eod ?? 'N/A',
        WorstClient: r.worstClientAcc !== null ? `${(r.worstClientAcc * 100).toFixed(1)}%` : 'N/A',
        Epsilon: r.epsilon,
        MIA_AUC: r.miaAuc,
        MinRejectedRds: r.minorityRejectedRounds
    })));

    console.log('\nKey Findings:');
    for (const f of report.findings) {
        console.log(` - ${f}`);
    }

    const outDir = path.resolve(process.cwd(), opts.out);
    fs.mkdirSync(outDir, { recursive: true });

    const baseName = `${report.id}-seed${report.seed}`;
    const csvPath = path.join(outDir, `${baseName}-results.csv`);
    const cardPath = path.join(outDir, `${baseName}-model-card.md`);
    const jsonPath = path.join(outDir, `${baseName}-report.json`);

    fs.writeFileSync(csvPath, generateResultsCsv(report), 'utf8');
    fs.writeFileSync(cardPath, generateModelCardMarkdown({ report }), 'utf8');
    fs.writeFileSync(jsonPath, generateAuditBundleJson({ report }), 'utf8');

    console.log(`\nExported artifacts to ${outDir}:`);
    console.log(` - ${csvPath}`);
    console.log(` - ${cardPath}`);
    console.log(` - ${jsonPath}`);
}

main();
