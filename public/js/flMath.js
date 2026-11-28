import { createRng } from './prng.js';
import { DATASET_CATALOG, buildDatasetPartition } from './datasets.js';
import { mlpEvaluate, mlpSampleLoss, mlpTrainEpochs } from './mlp.js';
import { clipAndNoiseUpdate } from './dpAccountant.js';
import { aggregateUpdates } from './aggregators.js';
import { computeGroupFairness } from './fairness.js';

// Phase 1 backwards-compatible metadata & functions
export const FL_DATASETS = {
    salary: {
        name: 'Salary Predictor (Linear Regression)',
        desc: 'y = w * x + b (MSE)',
        lossLabel: 'Local Loss (MSE)',
        weightLabel: 'Model Weight (w)',
        implemented: true
    },
    churn: {
        name: 'Customer Churn (2D Logistic)',
        desc: '2D Binary Classification (BCE)',
        lossLabel: 'Local Loss (BCE)',
        weightLabel: 'Weights (w1, w2)',
        implemented: true
    },
    digits: {
        name: '8x8 Digit Pattern Recognizer',
        desc: '64px Multi-Class NN',
        lossLabel: 'Cross-Entropy Loss',
        weightLabel: 'MLP Params',
        implemented: true
    }
};

function gaussianNoise(std) {
    let u1 = Math.random();
    const u2 = Math.random();
    if (u1 < 1e-12) u1 = 1e-12;
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2) * std;
}

function sigmoid(z) {
    if (z >= 0) {
        const ez = Math.exp(-z);
        return 1 / (1 + ez);
    }
    const ez = Math.exp(z);
    return ez / (1 + ez);
}

export function generateDataset(datasetKey, count = 100) {
    const samples = [];
    if (datasetKey === 'salary') {
        for (let i = 0; i < count; i++) {
            const x = Math.random() * 10;
            const y = 2.5 * x + 10 + (Math.random() - 0.5) * 2;
            samples.push({ x, y });
        }
        return { samples, initialParams: { w: 0.1, b: 0.1 } };
    }
    if (datasetKey === 'churn') {
        for (let i = 0; i < count; i++) {
            const x1 = Math.random();
            const x2 = Math.random();
            const jitter = (Math.random() - 0.5) * 0.12;
            const label = (x1 + x2 + jitter > 1.0) ? 1 : 0;
            samples.push({ x1, x2, label });
        }
        return { samples, initialParams: { w1: 0.1, w2: 0.1, b: -0.1 } };
    }
    return { samples: [], initialParams: { w: 0, b: 0 } };
}

export function evaluateLoss(datasetKey, samples, params) {
    if (!Array.isArray(samples) || samples.length === 0) return null;
    const N = samples.length;
    if (datasetKey === 'salary') {
        let total = 0;
        for (const s of samples) {
            const err = (params.w * s.x + params.b) - s.y;
            total += err * err;
        }
        return Number((total / N).toFixed(4));
    }
    if (datasetKey === 'churn') {
        let total = 0;
        const eps = 1e-7;
        for (const s of samples) {
            const p = Math.min(1 - eps, Math.max(eps, sigmoid(params.w1 * s.x1 + params.w2 * s.x2 + params.b)));
            total += -(s.label * Math.log(p) + (1 - s.label) * Math.log(1 - p));
        }
        return Number((total / N).toFixed(4));
    }
    return null;
}

export function evaluateAccuracy(datasetKey, samples, params) {
    if (datasetKey !== 'churn' || !Array.isArray(samples) || samples.length === 0) return null;
    let correct = 0;
    for (const s of samples) {
        const p = sigmoid(params.w1 * s.x1 + params.w2 * s.x2 + params.b);
        if ((p >= 0.5 ? 1 : 0) === s.label) correct += 1;
    }
    return correct / samples.length;
}

function clipAndPerturbParams(oldParams, newParams, clipNorm, noiseStd) {
    const keys = Object.keys(oldParams);
    let sqNorm = 0;
    const deltas = {};
    for (const k of keys) {
        const d = newParams[k] - oldParams[k];
        deltas[k] = d;
        sqNorm += d * d;
    }
    const norm = Math.sqrt(sqNorm);
    const scale = (norm > clipNorm && norm > 0) ? (clipNorm / norm) : 1;
    const perturbed = {};
    for (const k of keys) {
        perturbed[k] = Number((oldParams[k] + deltas[k] * scale + gaussianNoise(noiseStd)).toFixed(4));
    }
    return { params: perturbed, clipped: scale < 1 };
}

export function trainLocalEpochs({
    datasetKey,
    samples,
    params,
    epochs = 5,
    lr = 0.01,
    addNoise = false,
    clipNorm = 1.0,
    noiseStd = 0.02
}) {
    if (datasetKey === 'digits') {
        throw new Error('Dataset "digits" is scheduled for Phase 2.');
    }
    if (!Array.isArray(samples) || samples.length === 0) {
        throw new Error('Cannot train on empty sample set.');
    }

    const N = samples.length;
    const epochLosses = [];
    const oldParams = { ...params };
    let current = { ...params };
    let clipped = false;

    if (datasetKey === 'salary') {
        const safeLr = Math.min(Math.max(Number(lr) || 0.01, 0.0001), 0.025);
        let w = Number(current.w) || 0;
        let b = Number(current.b) || 0;
        for (let ep = 0; ep < epochs; ep++) {
            let dw = 0;
            let db = 0;
            let totalLoss = 0;
            for (const s of samples) {
                const err = (w * s.x + b) - s.y;
                dw += (2 / N) * err * s.x;
                db += (2 / N) * err;
                totalLoss += err * err;
            }
            w -= safeLr * dw;
            b -= safeLr * db;
            epochLosses.push(Number((totalLoss / N).toFixed(4)));
        }
        current = { w: Number(w.toFixed(4)), b: Number(b.toFixed(4)) };
    } else if (datasetKey === 'churn') {
        const safeLr = Math.min(Math.max(Number(lr) || 0.05, 0.001), 0.5);
        let w1 = Number(current.w1) || 0;
        let w2 = Number(current.w2) || 0;
        let b = Number(current.b) || 0;
        const eps = 1e-7;
        for (let ep = 0; ep < epochs; ep++) {
            let dw1 = 0;
            let dw2 = 0;
            let db = 0;
            let totalLoss = 0;
            for (const s of samples) {
                const p = sigmoid(w1 * s.x1 + w2 * s.x2 + b);
                const err = p - s.label;
                dw1 += err * s.x1 / N;
                dw2 += err * s.x2 / N;
                db += err / N;
                const cp = Math.min(1 - eps, Math.max(eps, p));
                totalLoss += -(s.label * Math.log(cp) + (1 - s.label) * Math.log(1 - cp));
            }
            w1 -= safeLr * dw1;
            w2 -= safeLr * dw2;
            b -= safeLr * db;
            epochLosses.push(Number((totalLoss / N).toFixed(4)));
        }
        current = { w1: Number(w1.toFixed(4)), w2: Number(w2.toFixed(4)), b: Number(b.toFixed(4)) };
    }

    if (addNoise) {
        const noisy = clipAndPerturbParams(oldParams, current, clipNorm, noiseStd);
        current = noisy.params;
        clipped = noisy.clipped;
    }

    return {
        params: current,
        loss: evaluateLoss(datasetKey, samples, current),
        epochLosses,
        clipped
    };
}

export function aggregateFedAvg(updatesMap, expectedDatasetKey) {
    const entries = Object.values(updatesMap || {});
    const valid = [];
    let rejectedCount = 0;
    for (const u of entries) {
        if (!u || u.datasetKey !== expectedDatasetKey || typeof u.samples !== 'number' || u.samples <= 0 || !u.params) {
            rejectedCount += 1;
            continue;
        }
        valid.push(u);
    }
    if (valid.length === 0) return { params: null, participantCount: 0, totalSamples: 0, rejectedCount };
    const totalSamples = valid.reduce((sum, u) => sum + u.samples, 0);
    const paramKeys = Object.keys(valid[0].params);
    const agg = {};
    for (const key of paramKeys) agg[key] = 0;
    for (const u of valid) {
        const share = u.samples / totalSamples;
        for (const key of paramKeys) agg[key] += u.params[key] * share;
    }
    for (const key of paramKeys) agg[key] = Number(agg[key].toFixed(4));
    return { params: agg, participantCount: valid.length, totalSamples, rejectedCount };
}

// =========================================================================
// PHASE 2: UNIFIED RESPONSIBLE AI ENGINE (MLP + LINEAR + BYZANTINE + FAIRNESS)
// =========================================================================

export function applyAttackToSamples(datasetKey, samples, attackMode = 'honest') {
    if (attackMode !== 'label_flip') return samples;
    if (datasetKey === 'churn') {
        return samples.map((s) => ({ ...s, label: 1 - s.label }));
    }
    if (datasetKey === 'credit_fairness') {
        return samples.map((s) => ({ ...s, y: 1 - s.y }));
    }
    if (datasetKey === 'digits_mlp') {
        return samples.map((s) => ({ ...s, y: (s.y + 1) % 10 }));
    }
    if (datasetKey === 'salary') {
        return samples.map((s) => ({ ...s, y: -s.y }));
    }
    return samples;
}

export function applyAttackToUpdate(oldWeights, newWeights, attackMode = 'honest', seed = 99) {
    if (attackMode === 'sign_flip') {
        return newWeights.map((w, i) => Number((oldWeights[i] - 3 * (w - oldWeights[i])).toFixed(5)));
    }
    if (attackMode === 'gaussian_poison') {
        const rng = createRng(seed);
        return oldWeights.map((w) => Number((w + rng.gaussian(0, 2.5)).toFixed(5)));
    }
    if (attackMode === 'free_rider') {
        return oldWeights.slice();
    }
    return newWeights;
}

export function evaluateUnifiedModel({ datasetKey, spec, weights, samples }) {
    if (!Array.isArray(samples) || samples.length === 0) {
        return { loss: null, accuracy: null, fairness: null };
    }

    if (datasetKey === 'salary') {
        const loss = evaluateLoss('salary', samples, { w: weights[0], b: weights[1] });
        return { loss, accuracy: null, fairness: null };
    }

    if (datasetKey === 'churn') {
        const params = { w1: weights[0], w2: weights[1], b: weights[2] };
        const loss = evaluateLoss('churn', samples, params);
        const accuracy = Number(evaluateAccuracy('churn', samples, params).toFixed(4));
        return { loss, accuracy, fairness: null };
    }

    const res = mlpEvaluate(spec, weights, samples);
    const fairness = DATASET_CATALOG[datasetKey]?.hasFairness
        ? computeGroupFairness(res.predictions)
        : null;
    return {
        loss: res.loss,
        accuracy: res.accuracy,
        fairness
    };
}

export function evaluateUnifiedSampleLoss({ datasetKey, spec, weights, sample }) {
    if (datasetKey === 'salary') {
        const err = (weights[0] * sample.x + weights[1]) - sample.y;
        return err * err;
    }
    if (datasetKey === 'churn') {
        const eps = 1e-7;
        const p = Math.min(1 - eps, Math.max(eps, sigmoid(weights[0] * sample.x1 + weights[1] * sample.x2 + weights[2])));
        return -(sample.label * Math.log(p) + (1 - sample.label) * Math.log(1 - p));
    }
    return mlpSampleLoss(spec, weights, sample);
}

export function runUnifiedLocalTrain({
    datasetKey,
    spec,
    samples,
    weights,
    globalWeights = null,
    epochs = 5,
    lr = 0.05,
    mu = 0,
    dpEnabled = false,
    clipNorm = 1.0,
    noiseMultiplier = 0.5,
    attackMode = 'honest',
    seed = 42
}) {
    const poisonedSamples = applyAttackToSamples(datasetKey, samples, attackMode);
    let trainedWeights;
    let epochLosses = [];

    if (datasetKey === 'salary') {
        const res = trainLocalEpochs({
            datasetKey: 'salary',
            samples: poisonedSamples,
            params: { w: weights[0], b: weights[1] },
            epochs,
            lr,
            addNoise: false
        });
        trainedWeights = [res.params.w, res.params.b];
        epochLosses = res.epochLosses;
    } else if (datasetKey === 'churn') {
        const res = trainLocalEpochs({
            datasetKey: 'churn',
            samples: poisonedSamples,
            params: { w1: weights[0], w2: weights[1], b: weights[2] },
            epochs,
            lr,
            addNoise: false
        });
        trainedWeights = [res.params.w1, res.params.w2, res.params.b];
        epochLosses = res.epochLosses;
    } else {
        const res = mlpTrainEpochs({
            spec,
            weights,
            globalWeights: globalWeights || weights,
            samples: poisonedSamples,
            epochs,
            lr,
            mu,
            seed
        });
        trainedWeights = res.weights;
        epochLosses = res.epochLosses;
    }

    trainedWeights = applyAttackToUpdate(weights, trainedWeights, attackMode, seed);

    let dpMeta = { rawNorm: null, clippedNorm: null, wasClipped: false };
    if (dpEnabled) {
        const dpRes = clipAndNoiseUpdate({
            oldWeights: weights,
            newWeights: trainedWeights,
            clipNorm,
            noiseMultiplier,
            rng: createRng(seed + epochs)
        });
        trainedWeights = dpRes.weights;
        dpMeta = {
            rawNorm: dpRes.rawNorm,
            clippedNorm: dpRes.clippedNorm,
            wasClipped: dpRes.wasClipped
        };
    }

    const evalRes = evaluateUnifiedModel({
        datasetKey,
        spec,
        weights: trainedWeights,
        samples
    });

    return {
        weights: trainedWeights,
        epochLosses,
        loss: evalRes.loss,
        accuracy: evalRes.accuracy,
        fairness: evalRes.fairness,
        dpMeta
    };
}

export function runSimulatedCohortRound({
    datasetKey,
    spec,
    globalWeights,
    evalSet,
    method = 'fedavg',
    epochs = 6,
    lr = 0.08,
    dpEnabled = false,
    clipNorm = 1.0,
    noiseMultiplier = 0.5,
    attackerMode = 'honest',
    roundSeed = 100
}) {
    const mu = method === 'fedprox' ? 0.05 : 0;
    const profiles = [
        { user: 'Node-A (IID)', skew: 'iid', attack: 'honest' },
        { user: 'Node-B (Maj)', skew: 'majority_heavy', attack: 'honest' },
        { user: 'Node-C (Min)', skew: 'minority_heavy', attack: 'honest' },
        { user: 'Node-D (IID)', skew: 'iid', attack: 'honest' },
        { user: attackerMode === 'honest' ? 'Node-E (IID)' : `Node-E (${attackerMode})`, skew: 'iid', attack: attackerMode }
    ];

    const updates = profiles.map((p, idx) => {
        const part = buildDatasetPartition({
            datasetKey,
            count: 90,
            evalCount: 20,
            skewProfile: p.skew,
            seed: roundSeed + idx * 17
        });
        const trained = runUnifiedLocalTrain({
            datasetKey,
            spec,
            samples: part.train,
            weights: globalWeights,
            globalWeights,
            epochs,
            lr,
            mu,
            dpEnabled,
            clipNorm,
            noiseMultiplier,
            attackMode: p.attack,
            seed: roundSeed + idx * 31
        });
        return {
            user: p.user,
            datasetKey,
            samples: part.train.length,
            weights: trained.weights
        };
    });

    const agg = aggregateUpdates({
        method,
        globalWeights,
        updates,
        expectedDatasetKey: datasetKey,
        numByzantine: attackerMode === 'honest' ? 0 : 1
    });

    const evalRes = evaluateUnifiedModel({
        datasetKey,
        spec,
        weights: agg.weights,
        samples: evalSet
    });

    return {
        ...agg,
        evalLoss: evalRes.loss,
        evalAccuracy: evalRes.accuracy,
        fairness: evalRes.fairness
    };
}
