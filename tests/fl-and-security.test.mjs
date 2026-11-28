import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
    generateDataset,
    trainLocalEpochs,
    aggregateFedAvg,
    evaluateAccuracy
} from '../public/js/flMath.js';

const require = createRequire(import.meta.url);
const {
    isLoopbackAddress,
    isValidIpv4,
    sanitizeLanName,
    validateOllamaHost
} = require('../src/server/config.js');

test('Salary linear regression converges cleanly with default lr=0.01', () => {
    const { samples, initialParams } = generateDataset('salary', 100);
    let params = initialParams;
    const losses = [];

    for (let round = 0; round < 20; round++) {
        const res = trainLocalEpochs({
            datasetKey: 'salary',
            samples,
            params,
            epochs: 15,
            lr: 0.01,
            addNoise: false
        });
        params = res.params;
        losses.push(res.loss);
        assert.ok(Number.isFinite(res.loss));
        assert.ok(Number.isFinite(params.w));
        assert.ok(Number.isFinite(params.b));
    }

    assert.ok(losses[losses.length - 1] < losses[0], 'Loss must strictly decrease');
    assert.ok(losses[losses.length - 1] < 5.0, `Expected low final MSE, got ${losses[losses.length - 1]}`);
    assert.ok(Math.abs(params.w - 2.5) < 0.6, `Expected w near 2.5, got ${params.w}`);
});

test('Churn 2D logistic regression trains and improves accuracy', () => {
    const { samples, initialParams } = generateDataset('churn', 120);
    const res = trainLocalEpochs({
        datasetKey: 'churn',
        samples,
        params: initialParams,
        epochs: 120,
        lr: 0.25,
        addNoise: false
    });

    assert.ok(res.epochLosses[res.epochLosses.length - 1] < res.epochLosses[0]);
    const acc = evaluateAccuracy('churn', samples, res.params);
    assert.ok(acc > 0.75, `Expected accuracy > 0.75, got ${acc}`);
});

test('Clipped Gaussian noise keeps parameters finite and rejects unimplemented digits', () => {
    const { samples, initialParams } = generateDataset('salary', 100);
    const res = trainLocalEpochs({
        datasetKey: 'salary',
        samples,
        params: initialParams,
        epochs: 5,
        lr: 0.01,
        addNoise: true,
        clipNorm: 1.0,
        noiseStd: 0.02
    });
    assert.ok(Number.isFinite(res.params.w));
    assert.ok(Number.isFinite(res.params.b));
    assert.equal(res.clipped, true);

    assert.throws(() => {
        trainLocalEpochs({
            datasetKey: 'digits',
            samples: [{ x: 1 }],
            params: { w: 0, b: 0 }
        });
    }, /Phase 2/);
});

test('aggregateFedAvg weights updates by sample count and filters mismatched datasets', () => {
    const agg = aggregateFedAvg({
        host: { user: 'Prof', datasetKey: 'salary', samples: 100, params: { w: 2.0, b: 8.0 } },
        student1: { user: 'S1', datasetKey: 'salary', samples: 300, params: { w: 4.0, b: 12.0 } },
        wrongDataset: { user: 'S2', datasetKey: 'churn', samples: 100, params: { w1: 1, w2: 1, b: 0 } }
    }, 'salary');

    assert.equal(agg.participantCount, 2);
    assert.equal(agg.totalSamples, 400);
    assert.equal(agg.rejectedCount, 1);
    assert.equal(agg.params.w, 3.5);
    assert.equal(agg.params.b, 11.0);
});

test('Server config validators reject SSRF hosts and malformed IPv4/LAN names', () => {
    assert.equal(isLoopbackAddress('127.0.0.1'), true);
    assert.equal(isLoopbackAddress('::1'), true);
    assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
    assert.equal(isLoopbackAddress('192.168.1.20'), false);

    assert.equal(isValidIpv4('192.168.1.42'), true);
    assert.equal(isValidIpv4('999.1.1.1'), false);
    assert.equal(isValidIpv4('01.2.3.4'), false);

    assert.equal(sanitizeLanName('  Lab\x00Mesh \n '), 'LabMesh');
    assert.equal(validateOllamaHost('http://localhost:11434/'), 'http://localhost:11434');
    assert.equal(validateOllamaHost('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');

    assert.throws(() => validateOllamaHost('http://169.254.169.254'), /loopback/);
    assert.throws(() => validateOllamaHost('http://192.168.1.10:11434'), /loopback/);
    assert.throws(() => validateOllamaHost('ftp://localhost:21'), /http or https/);
});
