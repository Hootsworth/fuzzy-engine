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
        desc: 'Phase 2 · Neural Net',
        lossLabel: 'Local Loss (N/A)',
        weightLabel: 'Model Weight',
        implemented: false
    }
};

function gaussianNoise(std) {
    let u1 = Math.random();
    let u2 = Math.random();
    if (u1 < 1e-12) u1 = 1e-12;
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return z0 * std;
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
        return {
            samples,
            initialParams: { w: 0.1, b: 0.1 }
        };
    }

    if (datasetKey === 'churn') {
        for (let i = 0; i < count; i++) {
            const x1 = Math.random();
            const x2 = Math.random();
            const jitter = (Math.random() - 0.5) * 0.12;
            const label = (x1 + x2 + jitter > 1.0) ? 1 : 0;
            samples.push({ x1, x2, label });
        }
        return {
            samples,
            initialParams: { w1: 0.1, w2: 0.1, b: -0.1 }
        };
    }

    return {
        samples: [],
        initialParams: { w: 0, b: 0 }
    };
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
        const pred = p >= 0.5 ? 1 : 0;
        if (pred === s.label) correct += 1;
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
        const val = oldParams[k] + deltas[k] * scale + gaussianNoise(noiseStd);
        perturbed[k] = Number(val.toFixed(4));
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
    if (!FL_DATASETS[datasetKey]?.implemented) {
        throw new Error(`Dataset "${datasetKey}" is scheduled for Phase 2.`);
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

            if (!Number.isFinite(w) || !Number.isFinite(b) || !Number.isFinite(totalLoss)) {
                throw new Error('Training diverged; lower the learning rate.');
            }
            epochLosses.push(Number((totalLoss / N).toFixed(4)));
        }

        current = {
            w: Number(w.toFixed(4)),
            b: Number(b.toFixed(4))
        };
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
                const z = w1 * s.x1 + w2 * s.x2 + b;
                const p = sigmoid(z);
                const err = p - s.label;
                dw1 += err * s.x1 / N;
                dw2 += err * s.x2 / N;
                db += err / N;

                const clampedP = Math.min(1 - eps, Math.max(eps, p));
                totalLoss += -(s.label * Math.log(clampedP) + (1 - s.label) * Math.log(1 - clampedP));
            }
            w1 -= safeLr * dw1;
            w2 -= safeLr * dw2;
            b -= safeLr * db;

            if (!Number.isFinite(w1) || !Number.isFinite(w2) || !Number.isFinite(b)) {
                throw new Error('Logistic training diverged.');
            }
            epochLosses.push(Number((totalLoss / N).toFixed(4)));
        }

        current = {
            w1: Number(w1.toFixed(4)),
            w2: Number(w2.toFixed(4)),
            b: Number(b.toFixed(4))
        };
    }

    if (addNoise) {
        const noisy = clipAndPerturbParams(oldParams, current, clipNorm, noiseStd);
        current = noisy.params;
        clipped = noisy.clipped;
    }

    const finalLoss = evaluateLoss(datasetKey, samples, current);
    return {
        params: current,
        loss: finalLoss,
        epochLosses,
        clipped
    };
}

export function aggregateFedAvg(updatesMap, expectedDatasetKey) {
    const entries = Object.values(updatesMap || {});
    const valid = [];
    let rejectedCount = 0;

    for (const u of entries) {
        if (!u || u.datasetKey !== expectedDatasetKey || typeof u.samples !== 'number' || u.samples <= 0 || !u.params || typeof u.params !== 'object') {
            rejectedCount += 1;
            continue;
        }
        const paramValues = Object.values(u.params);
        if (paramValues.length === 0 || paramValues.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
            rejectedCount += 1;
            continue;
        }
        valid.push(u);
    }

    if (valid.length === 0) {
        return {
            params: null,
            participantCount: 0,
            totalSamples: 0,
            rejectedCount
        };
    }

    const totalSamples = valid.reduce((sum, u) => sum + u.samples, 0);
    const paramKeys = Object.keys(valid[0].params);
    const agg = {};
    for (const key of paramKeys) {
        agg[key] = 0;
    }

    for (const u of valid) {
        const weightShare = u.samples / totalSamples;
        for (const key of paramKeys) {
            const val = u.params[key];
            if (typeof val !== 'number' || !Number.isFinite(val)) {
                throw new Error(`Missing or invalid parameter "${key}" in update.`);
            }
            agg[key] += val * weightShare;
        }
    }

    for (const key of paramKeys) {
        agg[key] = Number(agg[key].toFixed(4));
    }

    return {
        params: agg,
        participantCount: valid.length,
        totalSamples,
        rejectedCount
    };
}
