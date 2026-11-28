export const AGGREGATORS = [
    { id: 'fedavg', label: 'FedAvg (Weighted Mean)' },
    { id: 'fedprox', label: 'FedProx (Proximal Mean)' },
    { id: 'median', label: 'Coordinate-wise Median' },
    { id: 'trimmed_mean', label: 'Trimmed Mean (β=0.2)' },
    { id: 'krum', label: 'Krum (Byzantine-Robust)' },
    { id: 'multi_krum', label: 'Multi-Krum' }
];

function medianOfSorted(sorted) {
    const n = sorted.length;
    const mid = Math.floor(n / 2);
    if (n % 2 === 1) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
}

function l2DistanceSq(a, b) {
    let sum = 0;
    for (let i = 0; i < a.length; i++) {
        const d = a[i] - b[i];
        sum += d * d;
    }
    return sum;
}

function cosineSimilarity(a, b) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function computeCoordinateMedian(vectors) {
    const dim = vectors[0].length;
    const out = new Array(dim);
    const col = new Array(vectors.length);
    for (let j = 0; j < dim; j++) {
        for (let i = 0; i < vectors.length; i++) {
            col[i] = vectors[i][j];
        }
        col.sort((a, b) => a - b);
        out[j] = medianOfSorted(col);
    }
    return out;
}

export function aggregateUpdates({
    method = 'fedavg',
    globalWeights,
    updates,
    expectedDatasetKey,
    trimFraction = 0.2,
    numByzantine = 1
}) {
    const valid = [];
    let mismatchedCount = 0;

    for (const u of updates || []) {
        if (
            !u ||
            (expectedDatasetKey && u.datasetKey !== expectedDatasetKey) ||
            typeof u.samples !== 'number' ||
            u.samples <= 0 ||
            !Array.isArray(u.weights) ||
            u.weights.length === 0 ||
            u.weights.some((v) => typeof v !== 'number' || !Number.isFinite(v))
        ) {
            mismatchedCount += 1;
            continue;
        }
        if (globalWeights && u.weights.length !== globalWeights.length) {
            mismatchedCount += 1;
            continue;
        }
        valid.push(u);
    }

    if (valid.length === 0) {
        return {
            weights: null,
            participantCount: 0,
            totalSamples: 0,
            mismatchedCount,
            rejectedUsers: [],
            diagnostics: []
        };
    }

    const n = valid.length;
    const dim = valid[0].weights.length;
    const base = globalWeights && globalWeights.length === dim ? globalWeights : new Array(dim).fill(0);
    const deltas = valid.map((u) => u.weights.map((v, idx) => v - base[idx]));
    const medianDelta = computeCoordinateMedian(deltas);

    // Pairwise distances for Krum / Multi-Krum diagnostics
    const f = Math.min(Math.max(0, numByzantine), Math.max(0, Math.floor((n - 3) / 2)));
    const neighborCount = Math.max(1, n - f - 2);
    const krumScores = new Array(n).fill(0);

    for (let i = 0; i < n; i++) {
        const dists = [];
        for (let j = 0; j < n; j++) {
            if (i === j) continue;
            dists.push(l2DistanceSq(valid[i].weights, valid[j].weights));
        }
        dists.sort((a, b) => a - b);
        let score = 0;
        for (let k = 0; k < Math.min(neighborCount, dists.length); k++) {
            score += dists[k];
        }
        krumScores[i] = Number(score.toFixed(4));
    }

    const acceptedFlags = new Array(n).fill(true);
    let aggWeights = new Array(dim).fill(0);

    if (method === 'median') {
        aggWeights = computeCoordinateMedian(valid.map((u) => u.weights));
    } else if (method === 'trimmed_mean') {
        const trimK = Math.min(Math.floor(n * trimFraction), Math.floor((n - 1) / 2));
        const col = new Array(n);
        for (let j = 0; j < dim; j++) {
            for (let i = 0; i < n; i++) col[i] = valid[i].weights[j];
            col.sort((a, b) => a - b);
            let sum = 0;
            const kept = n - 2 * trimK;
            for (let i = trimK; i < n - trimK; i++) sum += col[i];
            aggWeights[j] = sum / kept;
        }
    } else if (method === 'krum' || method === 'multi_krum') {
        const indexed = krumScores.map((score, idx) => ({ idx, score })).sort((a, b) => a.score - b.score);
        const keepCount = method === 'krum' ? 1 : Math.max(1, n - Math.max(1, f));
        const selected = new Set(indexed.slice(0, keepCount).map((x) => x.idx));

        for (let i = 0; i < n; i++) {
            acceptedFlags[i] = selected.has(i);
        }

        for (let j = 0; j < dim; j++) {
            let sum = 0;
            for (const idx of selected) {
                sum += valid[idx].weights[j];
            }
            aggWeights[j] = sum / selected.size;
        }
    } else {
        // FedAvg / FedProx weighted average
        const total = valid.reduce((sum, u) => sum + u.samples, 0);
        for (const u of valid) {
            const share = u.samples / total;
            for (let j = 0; j < dim; j++) {
                aggWeights[j] += u.weights[j] * share;
            }
        }
    }

    const totalSamples = valid.reduce((sum, u) => sum + u.samples, 0);
    const rejectedUsers = [];
    const diagnostics = valid.map((u, idx) => {
        const delta = deltas[idx];
        const norm = Math.sqrt(delta.reduce((acc, v) => acc + v * v, 0));
        const cos = cosineSimilarity(delta, medianDelta);
        const accepted = acceptedFlags[idx];
        if (!accepted) rejectedUsers.push(u.user);
        return {
            user: u.user,
            samples: u.samples,
            l2Norm: Number(norm.toFixed(4)),
            cosineToMedian: Number(cos.toFixed(4)),
            krumScore: krumScores[idx],
            accepted
        };
    });

    return {
        weights: aggWeights.map((v) => Number(v.toFixed(5))),
        participantCount: n,
        totalSamples,
        mismatchedCount,
        rejectedUsers,
        diagnostics
    };
}
