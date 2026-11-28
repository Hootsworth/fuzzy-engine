import { createRng } from './prng.js';

export function createMlpSpec({ inputDim, hiddenDim, outputDim, task = 'binary' }) {
    return {
        inputDim,
        hiddenDim,
        outputDim,
        task,
        w1Size: hiddenDim * inputDim,
        b1Size: hiddenDim,
        w2Size: outputDim * hiddenDim,
        b2Size: outputDim,
        totalParams: hiddenDim * inputDim + hiddenDim + outputDim * hiddenDim + outputDim
    };
}

export function initMlpWeights(spec, seed = 42) {
    const rng = createRng(seed);
    const weights = new Array(spec.totalParams).fill(0);

    const w1Std = Math.sqrt(2 / spec.inputDim);
    for (let i = 0; i < spec.w1Size; i++) {
        weights[i] = Number(rng.gaussian(0, w1Std).toFixed(5));
    }

    const w2Offset = spec.w1Size + spec.b1Size;
    const w2Std = Math.sqrt(1 / spec.hiddenDim);
    for (let i = 0; i < spec.w2Size; i++) {
        weights[w2Offset + i] = Number(rng.gaussian(0, w2Std).toFixed(5));
    }

    return weights;
}

function sigmoid(z) {
    if (z >= 0) {
        const ez = Math.exp(-z);
        return 1 / (1 + ez);
    }
    const ez = Math.exp(z);
    return ez / (1 + ez);
}

function softmax(logits) {
    let maxVal = -Infinity;
    for (let i = 0; i < logits.length; i++) {
        if (logits[i] > maxVal) maxVal = logits[i];
    }
    const exps = new Array(logits.length);
    let sum = 0;
    for (let i = 0; i < logits.length; i++) {
        const v = Math.exp(logits[i] - maxVal);
        exps[i] = v;
        sum += v;
    }
    for (let i = 0; i < logits.length; i++) {
        exps[i] /= sum;
    }
    return exps;
}

export function mlpPredictOne(spec, weights, x) {
    const { inputDim, hiddenDim, outputDim, task, w1Size, b1Size, w2Size } = spec;
    const b1Offset = w1Size;
    const w2Offset = w1Size + b1Size;
    const b2Offset = w2Offset + w2Size;

    const preHidden = new Array(hiddenDim);
    const hidden = new Array(hiddenDim);

    for (let h = 0; h < hiddenDim; h++) {
        let sum = weights[b1Offset + h];
        const row = h * inputDim;
        for (let j = 0; j < inputDim; j++) {
            sum += weights[row + j] * x[j];
        }
        preHidden[h] = sum;
        hidden[h] = sum > 0 ? sum : 0;
    }

    const logits = new Array(outputDim);
    for (let o = 0; o < outputDim; o++) {
        let sum = weights[b2Offset + o];
        const row = w2Offset + o * hiddenDim;
        for (let h = 0; h < hiddenDim; h++) {
            sum += weights[row + h] * hidden[h];
        }
        logits[o] = sum;
    }

    const probs = task === 'binary' ? [sigmoid(logits[0])] : softmax(logits);
    return { probs, hidden, preHidden };
}

export function mlpSampleLoss(spec, weights, sample) {
    const { probs } = mlpPredictOne(spec, weights, sample.x);
    const eps = 1e-7;
    if (spec.task === 'binary') {
        const p = Math.min(1 - eps, Math.max(eps, probs[0]));
        return -(sample.y * Math.log(p) + (1 - sample.y) * Math.log(1 - p));
    }
    const p = Math.min(1 - eps, Math.max(eps, probs[sample.y] ?? eps));
    return -Math.log(p);
}

export function mlpEvaluate(spec, weights, samples) {
    if (!Array.isArray(samples) || samples.length === 0) {
        return { loss: null, accuracy: null, predictions: [] };
    }

    let totalLoss = 0;
    let correct = 0;
    const predictions = [];

    for (const s of samples) {
        const { probs } = mlpPredictOne(spec, weights, s.x);
        const eps = 1e-7;
        let pred = 0;
        let sampleLoss = 0;

        if (spec.task === 'binary') {
            const p = Math.min(1 - eps, Math.max(eps, probs[0]));
            sampleLoss = -(s.y * Math.log(p) + (1 - s.y) * Math.log(1 - p));
            pred = p >= 0.5 ? 1 : 0;
        } else {
            let bestIdx = 0;
            let bestProb = probs[0];
            for (let k = 1; k < probs.length; k++) {
                if (probs[k] > bestProb) {
                    bestProb = probs[k];
                    bestIdx = k;
                }
            }
            pred = bestIdx;
            const py = Math.min(1 - eps, Math.max(eps, probs[s.y] ?? eps));
            sampleLoss = -Math.log(py);
        }

        totalLoss += sampleLoss;
        if (pred === s.y) correct += 1;
        predictions.push({
            y: s.y,
            pred,
            group: s.group,
            prob: probs[0],
            loss: sampleLoss
        });
    }

    return {
        loss: Number((totalLoss / samples.length).toFixed(4)),
        accuracy: Number((correct / samples.length).toFixed(4)),
        predictions
    };
}

export function mlpTrainEpochs({
    spec,
    weights,
    globalWeights = null,
    samples,
    epochs = 5,
    lr = 0.05,
    mu = 0,
    l2 = 1e-4,
    batchSize = 32,
    seed = 42
}) {
    if (!Array.isArray(samples) || samples.length === 0) {
        throw new Error('Cannot train MLP on empty sample set.');
    }

    const w = weights.slice();
    const { inputDim, hiddenDim, outputDim, task, w1Size, b1Size, w2Size, totalParams } = spec;
    const b1Offset = w1Size;
    const w2Offset = w1Size + b1Size;
    const b2Offset = w2Offset + w2Size;
    const rng = createRng(seed);
    const epochLosses = [];

    for (let ep = 0; ep < epochs; ep++) {
        const ordered = rng.shuffle(samples);

        for (let start = 0; start < ordered.length; start += batchSize) {
            const end = Math.min(ordered.length, start + batchSize);
            const bs = end - start;
            const grads = new Float64Array(totalParams);

            for (let idx = start; idx < end; idx++) {
                const s = ordered[idx];
                const { probs, hidden, preHidden } = mlpPredictOne(spec, w, s.x);

                const dLogits = new Array(outputDim);
                if (task === 'binary') {
                    dLogits[0] = probs[0] - s.y;
                } else {
                    for (let o = 0; o < outputDim; o++) {
                        dLogits[o] = probs[o] - (o === s.y ? 1 : 0);
                    }
                }

                const dHidden = new Float64Array(hiddenDim);
                for (let o = 0; o < outputDim; o++) {
                    const dl = dLogits[o];
                    grads[b2Offset + o] += dl;
                    const row = w2Offset + o * hiddenDim;
                    for (let h = 0; h < hiddenDim; h++) {
                        grads[row + h] += dl * hidden[h];
                        dHidden[h] += dl * w[row + h];
                    }
                }

                for (let h = 0; h < hiddenDim; h++) {
                    if (preHidden[h] <= 0) continue;
                    const dh = dHidden[h];
                    grads[b1Offset + h] += dh;
                    const row = h * inputDim;
                    for (let j = 0; j < inputDim; j++) {
                        grads[row + j] += dh * s.x[j];
                    }
                }
            }

            const invBs = 1 / bs;
            for (let i = 0; i < totalParams; i++) {
                let g = grads[i] * invBs + l2 * w[i];
                if (mu > 0 && globalWeights) {
                    g += mu * (w[i] - globalWeights[i]);
                }
                w[i] -= lr * g;
            }
        }

        const evalRes = mlpEvaluate(spec, w, samples);
        if (!Number.isFinite(evalRes.loss)) {
            throw new Error('MLP training diverged; lower the learning rate.');
        }
        epochLosses.push(evalRes.loss);
    }

    const finalEval = mlpEvaluate(spec, w, samples);
    const rounded = w.map((v) => Number(v.toFixed(5)));
    return {
        weights: rounded,
        epochLosses,
        finalLoss: finalEval.loss,
        finalAccuracy: finalEval.accuracy
    };
}
