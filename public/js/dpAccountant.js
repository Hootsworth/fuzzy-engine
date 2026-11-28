import { createRng } from './prng.js';

export function clipAndNoiseUpdate({
    oldWeights,
    newWeights,
    clipNorm = 1.0,
    noiseMultiplier = 0.5,
    rng = null
}) {
    const rand = rng || createRng(Date.now() & 0xfffffff);
    const len = oldWeights.length;
    const deltas = new Array(len);
    let sqNorm = 0;

    for (let i = 0; i < len; i++) {
        const d = (newWeights[i] ?? 0) - (oldWeights[i] ?? 0);
        deltas[i] = d;
        sqNorm += d * d;
    }

    const rawNorm = Math.sqrt(sqNorm);
    const safeClip = Math.max(Number(clipNorm) || 1.0, 1e-6);
    const scale = rawNorm > safeClip && rawNorm > 0 ? (safeClip / rawNorm) : 1.0;
    const sigma = Math.max(Number(noiseMultiplier) || 0, 0);
    const noiseStd = sigma * safeClip;

    const out = new Array(len);
    let clippedSqNorm = 0;
    for (let i = 0; i < len; i++) {
        const clippedDelta = deltas[i] * scale;
        clippedSqNorm += clippedDelta * clippedDelta;
        const noise = noiseStd > 0 ? rand.gaussian(0, noiseStd) : 0;
        out[i] = Number((oldWeights[i] + clippedDelta + noise).toFixed(5));
    }

    return {
        weights: out,
        rawNorm: Number(rawNorm.toFixed(4)),
        clippedNorm: Number(Math.sqrt(clippedSqNorm).toFixed(4)),
        wasClipped: scale < 1.0
    };
}

function logSumExp(a, b) {
    const m = Math.max(a, b);
    if (!Number.isFinite(m)) return m;
    return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

// Conservative provable Rényi DP per-step bound for Gaussian mechanism with optional subsampling
function gaussianRdpStep(alpha, noiseMultiplier, sampleRate) {
    if (noiseMultiplier <= 0) return Infinity;
    const sigmaSq = noiseMultiplier * noiseMultiplier;
    const fullBatchRdp = alpha / (2 * sigmaSq);

    if (sampleRate >= 1) {
        return fullBatchRdp;
    }
    if (sampleRate <= 0) {
        return 0;
    }

    if (alpha < 2) {
        return fullBatchRdp;
    }

    // Convex combination upper bound using log-sum-exp for numerical stability
    const q = Math.min(1, Math.max(0, sampleRate));
    const logTerm0 = Math.log(1 - q);
    const logTerm1 = Math.log(q) + ((alpha - 1) * alpha) / (2 * sigmaSq);
    const subsampled = logSumExp(logTerm0, logTerm1) / (alpha - 1);
    return Math.min(fullBatchRdp, Math.max(0, subsampled));
}

export function createRdpAccountant({
    delta = 1e-5,
    orders = [1.5, 2, 3, 4, 5, 8, 16, 32, 64, 128]
} = {}) {
    const rdpTotals = new Array(orders.length).fill(0);
    let rounds = 0;

    function step({ noiseMultiplier = 0.5, sampleRate = 1.0 } = {}) {
        rounds += 1;
        for (let i = 0; i < orders.length; i++) {
            const cost = gaussianRdpStep(orders[i], noiseMultiplier, sampleRate);
            rdpTotals[i] += cost;
        }
        return getEpsilon();
    }

    function getEpsilon(deltaOverride = delta) {
        if (rounds === 0) {
            return {
                epsilon: 0,
                bestOrder: null,
                delta: deltaOverride,
                rounds: 0,
                status: 'Idle'
            };
        }

        const safeDelta = Math.min(0.5, Math.max(1e-12, deltaOverride));
        const logInvDelta = Math.log(1 / safeDelta);
        let bestEps = Infinity;
        let bestOrder = orders[0];

        for (let i = 0; i < orders.length; i++) {
            const alpha = orders[i];
            const rdp = rdpTotals[i];
            if (!Number.isFinite(rdp)) continue;
            const eps = rdp + logInvDelta / (alpha - 1);
            if (eps < bestEps) {
                bestEps = eps;
                bestOrder = alpha;
            }
        }

        const rounded = Number.isFinite(bestEps) ? Number(bestEps.toFixed(3)) : Infinity;
        let status = 'High / Exhausted';
        if (rounded < 2) status = 'Strong';
        else if (rounded < 8) status = 'Moderate';

        return {
            epsilon: rounded,
            bestOrder,
            delta: safeDelta,
            rounds,
            status
        };
    }

    function reset() {
        rdpTotals.fill(0);
        rounds = 0;
    }

    return {
        step,
        getEpsilon,
        reset
    };
}
