import { buildDatasetPartition } from './datasets.js';
import { createRdpAccountant } from './dpAccountant.js';
import { aggregateUpdates } from './aggregators.js';
import { computeClientFairness } from './fairness.js';
import { runMembershipInferenceAudit } from './privacyAudit.js';
import {
    runUnifiedLocalTrain,
    evaluateUnifiedModel,
    evaluateUnifiedSampleLoss
} from './flMath.js';

export const EXPERIMENT_PRESETS = {
    robustness_vs_fairness: {
        id: 'robustness_vs_fairness',
        title: 'Robustness vs. Minority Fairness under Byzantine Poisoning',
        datasetKey: 'credit_fairness',
        rounds: 4,
        epochsPerRound: 8,
        lr: 0.1,
        seed: 2026,
        clients: [
            { user: 'Node-1 (IID)', skew: 'iid', isAttackerSlot: false },
            { user: 'Node-2 (IID)', skew: 'iid', isAttackerSlot: false },
            { user: 'Node-3 (Maj-Heavy)', skew: 'majority_heavy', isAttackerSlot: false },
            { user: 'Node-4 (Min-Heavy)', skew: 'minority_heavy', isAttackerSlot: false },
            { user: 'Node-5 (Edge)', skew: 'iid', isAttackerSlot: true }
        ],
        runs: [
            { label: 'FedAvg (Honest)', method: 'fedavg', attackerMode: 'honest', dpEnabled: false },
            { label: 'FedAvg + Poison', method: 'fedavg', attackerMode: 'gaussian_poison', dpEnabled: false },
            { label: 'FedProx + Poison', method: 'fedprox', attackerMode: 'gaussian_poison', dpEnabled: false },
            { label: 'Median + Poison', method: 'median', attackerMode: 'gaussian_poison', dpEnabled: false },
            { label: 'Trimmed Mean + Poison', method: 'trimmed_mean', attackerMode: 'gaussian_poison', dpEnabled: false },
            { label: 'Krum + Poison', method: 'krum', attackerMode: 'gaussian_poison', dpEnabled: false },
            { label: 'Multi-Krum + Poison', method: 'multi_krum', attackerMode: 'gaussian_poison', dpEnabled: false }
        ]
    },
    privacy_utility_tradeoff: {
        id: 'privacy_utility_tradeoff',
        title: 'Privacy–Utility–MIA Tradeoff across (ε, δ)-DP Noise Levels',
        datasetKey: 'credit_fairness',
        rounds: 4,
        epochsPerRound: 8,
        lr: 0.1,
        seed: 3030,
        clients: [
            { user: 'Node-1 (IID)', skew: 'iid', isAttackerSlot: false },
            { user: 'Node-2 (IID)', skew: 'iid', isAttackerSlot: false },
            { user: 'Node-3 (Maj-Heavy)', skew: 'majority_heavy', isAttackerSlot: false },
            { user: 'Node-4 (Min-Heavy)', skew: 'minority_heavy', isAttackerSlot: false }
        ],
        runs: [
            { label: 'No DP (Baseline)', method: 'fedavg', attackerMode: 'honest', dpEnabled: false, clipNorm: 1.5, noiseMultiplier: 0 },
            { label: 'DP Weak (σ=0.3)', method: 'fedavg', attackerMode: 'honest', dpEnabled: true, clipNorm: 1.5, noiseMultiplier: 0.3 },
            { label: 'DP Balanced (σ=0.7)', method: 'fedavg', attackerMode: 'honest', dpEnabled: true, clipNorm: 1.5, noiseMultiplier: 0.7 },
            { label: 'DP Strong (σ=1.2)', method: 'fedavg', attackerMode: 'honest', dpEnabled: true, clipNorm: 1.5, noiseMultiplier: 1.2 },
            { label: 'DP Strict (σ=2.0)', method: 'fedavg', attackerMode: 'honest', dpEnabled: true, clipNorm: 1.5, noiseMultiplier: 2.0 }
        ]
    },
    non_iid_digits: {
        id: 'non_iid_digits',
        title: 'Non-IID Digit Recognition across Heterogeneous LAN Nodes',
        datasetKey: 'digits_mlp',
        rounds: 3,
        epochsPerRound: 8,
        lr: 0.14,
        seed: 4040,
        clients: [
            { user: 'Node-1 (Digits 0-4)', skew: 'majority_heavy', isAttackerSlot: false },
            { user: 'Node-2 (Digits 0-4)', skew: 'majority_heavy', isAttackerSlot: false },
            { user: 'Node-3 (Digits 5-9)', skew: 'minority_heavy', isAttackerSlot: false },
            { user: 'Node-4 (Digits 5-9)', skew: 'minority_heavy', isAttackerSlot: false }
        ],
        runs: [
            { label: 'FedAvg', method: 'fedavg', attackerMode: 'honest', dpEnabled: false },
            { label: 'FedProx', method: 'fedprox', attackerMode: 'honest', dpEnabled: false },
            { label: 'Trimmed Mean', method: 'trimmed_mean', attackerMode: 'honest', dpEnabled: false },
            { label: 'Multi-Krum', method: 'multi_krum', attackerMode: 'honest', dpEnabled: false }
        ]
    }
};

function generateFindings(summaryRows, trajectories) {
    if (!Array.isArray(summaryRows) || summaryRows.length === 0) return [];
    const findings = [];

    const byAcc = summaryRows
        .filter((r) => typeof r.finalAcc === 'number')
        .sort((a, b) => b.finalAcc - a.finalAcc);

    if (byAcc.length > 0) {
        const best = byAcc[0];
        findings.push(
            `Highest Eval Accuracy: "${best.label}" achieved ${(best.finalAcc * 100).toFixed(1)}% (Loss ${best.finalLoss}).`
        );
    }

    const withFairness = summaryRows.filter((r) => typeof r.dpd === 'number');
    if (withFairness.length > 0) {
        const fairest = withFairness.slice().sort((a, b) => a.dpd - b.dpd)[0];
        findings.push(
            `Lowest Demographic Parity Gap: "${fairest.label}" with DPD=${fairest.dpd} and EOD=${fairest.eod}.`
        );
    }

    const dpRuns = summaryRows.filter((r) => r.dpEnabled);
    if (dpRuns.length > 0) {
        const strictest = dpRuns.slice().sort((a, b) => a.epsilon - b.epsilon)[0];
        findings.push(
            `Strongest Privacy Guarantee: "${strictest.label}" reached ε=${strictest.epsilon} (MIA AUC=${strictest.miaAuc}, Risk=${strictest.miaRisk}).`
        );
    } else {
        const lowestMia = summaryRows.slice().sort((a, b) => a.miaAuc - b.miaAuc)[0];
        findings.push(
            `Lowest Membership Inference Risk: "${lowestMia.label}" recorded MIA ROC-AUC=${lowestMia.miaAuc} (${lowestMia.miaRisk}).`
        );
    }

    const minorityFlagged = summaryRows.filter((r) => r.minorityRejectedRounds > 0);
    if (minorityFlagged.length > 0) {
        const labels = minorityFlagged.map((r) => `"${r.label}" (${r.minorityRejectedRounds} rd)`).join(', ');
        findings.push(
            `Robustness–Fairness Alert: Byzantine filtering rejected an honest minority-skewed client in ${labels}, illustrating how outlier filters can exclude underrepresented nodes.`
        );
    }

    if (trajectories && Object.keys(trajectories).length > 0) {
        const attackedFedAvg = summaryRows.find((r) => r.method === 'fedavg' && r.attackerMode !== 'honest');
        const robustBest = summaryRows
            .filter((r) => r.attackerMode !== 'honest' && r.method !== 'fedavg' && typeof r.finalAcc === 'number')
            .sort((a, b) => b.finalAcc - a.finalAcc)[0];
        if (attackedFedAvg && robustBest && typeof attackedFedAvg.finalAcc === 'number') {
            const deltaPct = ((robustBest.finalAcc - attackedFedAvg.finalAcc) * 100).toFixed(1);
            findings.push(
                `Byzantine Defense Gain: "${robustBest.label}" outperformed poisoned FedAvg by ${deltaPct} percentage points (${(robustBest.finalAcc * 100).toFixed(1)}% vs ${(attackedFedAvg.finalAcc * 100).toFixed(1)}%).`
            );
        }
    }

    return findings;
}

export function runExperimentManifest(manifest, { onProgress } = {}) {
    const datasetKey = manifest.datasetKey || 'credit_fairness';
    const rounds = Math.max(1, Number(manifest.rounds) || 4);
    const epochsPerRound = Math.max(1, Number(manifest.epochsPerRound) || 8);
    const lr = Number(manifest.lr) || 0.1;
    const seed = Number(manifest.seed) || 2026;
    const clients = Array.isArray(manifest.clients) && manifest.clients.length > 0
        ? manifest.clients
        : EXPERIMENT_PRESETS.robustness_vs_fairness.clients;
    const runs = Array.isArray(manifest.runs) && manifest.runs.length > 0
        ? manifest.runs
        : EXPERIMENT_PRESETS.robustness_vs_fairness.runs;

    const basePartition = buildDatasetPartition({
        datasetKey,
        count: 100,
        evalCount: 120,
        skewProfile: 'iid',
        seed
    });

    const spec = basePartition.spec;
    const initialWeights = basePartition.initialWeights;
    const evalSet = basePartition.evalSet;

    const clientPartitions = clients.map((c, idx) => ({
        ...c,
        partition: buildDatasetPartition({
            datasetKey,
            count: 90,
            evalCount: 20,
            skewProfile: c.skew || 'iid',
            seed: seed + (idx + 1) * 101
        })
    }));

    const summaryRows = [];
    const trajectories = {};

    runs.forEach((runCfg, runIdx) => {
        const label = runCfg.label || `${runCfg.method}-${runIdx + 1}`;
        const method = runCfg.method || 'fedavg';
        const attackerMode = runCfg.attackerMode || 'honest';
        const dpEnabled = Boolean(runCfg.dpEnabled);
        const clipNorm = Number(runCfg.clipNorm) || 1.5;
        const noiseMultiplier = dpEnabled ? (Number(runCfg.noiseMultiplier) || 0.5) : 0;
        const mu = method === 'fedprox' ? 0.05 : 0;

        let globalWeights = initialWeights.slice();
        const rdp = createRdpAccountant({ delta: 1e-5 });
        const trajectory = [];
        let totalRejected = 0;
        let minorityRejectedRounds = 0;
        let totalCommBytes = 0;

        for (let r = 1; r <= rounds; r++) {
            const updates = clientPartitions.map((c, cIdx) => {
                const effectiveAttack = c.isAttackerSlot ? attackerMode : 'honest';
                const trained = runUnifiedLocalTrain({
                    datasetKey,
                    spec,
                    samples: c.partition.train,
                    weights: globalWeights,
                    globalWeights,
                    epochs: epochsPerRound,
                    lr,
                    mu,
                    dpEnabled,
                    clipNorm,
                    noiseMultiplier,
                    attackMode: effectiveAttack,
                    seed: seed + r * 997 + cIdx * 37
                });
                return {
                    user: c.user,
                    skew: c.skew,
                    isAttacker: effectiveAttack !== 'honest',
                    datasetKey,
                    samples: c.partition.train.length,
                    weights: trained.weights
                };
            });

            const numByzantine = updates.filter((u) => u.isAttacker).length;
            const agg = aggregateUpdates({
                method,
                globalWeights,
                updates,
                expectedDatasetKey: datasetKey,
                numByzantine: numByzantine > 0 ? numByzantine : 1
            });

            globalWeights = agg.weights;
            totalCommBytes += updates.length * globalWeights.length * 8;
            totalRejected += agg.rejectedUsers.length;

            const minorityRejected = clientPartitions.some(
                (c) => !c.isAttackerSlot && c.skew === 'minority_heavy' && agg.rejectedUsers.includes(c.user)
            );
            if (minorityRejected) minorityRejectedRounds += 1;

            const privacyState = dpEnabled
                ? rdp.step({ noiseMultiplier, sampleRate: 1.0 })
                : rdp.getEpsilon();

            const evalRes = evaluateUnifiedModel({
                datasetKey,
                spec,
                weights: globalWeights,
                samples: evalSet
            });

            const clientAccMap = {};
            for (const c of clientPartitions) {
                if (c.isAttackerSlot && attackerMode !== 'honest') continue;
                const cEval = evaluateUnifiedModel({
                    datasetKey,
                    spec,
                    weights: globalWeights,
                    samples: c.partition.train
                });
                if (typeof cEval.accuracy === 'number') {
                    clientAccMap[c.user] = cEval.accuracy;
                }
            }
            const clientFair = computeClientFairness(clientAccMap);

            trajectory.push({
                round: r,
                evalLoss: evalRes.loss,
                evalAccuracy: evalRes.accuracy,
                dpd: evalRes.fairness ? evalRes.fairness.demographicParityDiff : null,
                eod: evalRes.fairness ? evalRes.fairness.equalizedOddsDiff : null,
                g0Acc: evalRes.fairness ? evalRes.fairness.group0.accuracy : null,
                g1Acc: evalRes.fairness ? evalRes.fairness.group1.accuracy : null,
                worstClientAcc: clientFair.minAcc,
                meanClientAcc: clientFair.meanAcc,
                epsilon: privacyState.epsilon,
                privacyStatus: privacyState.status,
                rejectedUsers: agg.rejectedUsers,
                rejectedCount: agg.rejectedUsers.length,
                minorityRejected
            });

            if (typeof onProgress === 'function') {
                onProgress({ runIndex: runIdx, totalRuns: runs.length, label, round: r, totalRounds: rounds });
            }
        }

        const mia = runMembershipInferenceAudit({
            evaluateOneLoss: (sample) => evaluateUnifiedSampleLoss({
                datasetKey,
                spec,
                weights: globalWeights,
                sample
            }),
            memberSamples: clientPartitions[0].partition.train,
            nonMemberSamples: evalSet
        });

        const last = trajectory[trajectory.length - 1];
        trajectories[label] = trajectory;
        summaryRows.push({
            label,
            datasetKey,
            method,
            dpEnabled,
            noiseMultiplier,
            clipNorm,
            attackerMode,
            finalAcc: last.evalAccuracy,
            finalLoss: last.evalLoss,
            dpd: last.dpd,
            eod: last.eod,
            g0Acc: last.g0Acc,
            g1Acc: last.g1Acc,
            worstClientAcc: last.worstClientAcc,
            epsilon: last.epsilon,
            privacyStatus: last.privacyStatus,
            miaAuc: mia.aucRoc,
            miaAccuracy: mia.miaAccuracy,
            miaRisk: mia.riskLevel,
            totalRejected,
            minorityRejectedRounds,
            commBytes: totalCommBytes
        });
    });

    const findings = generateFindings(summaryRows, trajectories);

    return {
        id: manifest.id || 'custom_experiment',
        title: manifest.title || 'CARA Federated Learning Benchmark',
        datasetKey,
        seed,
        rounds,
        epochsPerRound,
        generatedAt: new Date().toISOString(),
        manifest,
        summaryRows,
        trajectories,
        findings
    };
}
