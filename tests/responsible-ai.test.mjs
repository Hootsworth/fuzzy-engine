import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import WebSocket from 'ws';

import { buildDatasetPartition } from '../public/js/datasets.js';
import { mlpTrainEpochs, mlpEvaluate, mlpSampleLoss } from '../public/js/mlp.js';
import { clipAndNoiseUpdate, createRdpAccountant } from '../public/js/dpAccountant.js';
import { computeGroupFairness } from '../public/js/fairness.js';
import { runMembershipInferenceAudit } from '../public/js/privacyAudit.js';
import { runSimulatedCohortRound } from '../public/js/flMath.js';
import { createRng } from '../public/js/prng.js';

const require = createRequire(import.meta.url);
const { createNodeIdentity, verifySignature } = require('../src/server/crypto.js');
const { createAuditLedger } = require('../src/server/ledger.js');
const { createAppServer } = require('../src/server/httpServer.js');

test('Credit Fairness MLP converges and computes DPD/EOD group fairness', () => {
    const part = buildDatasetPartition({
        datasetKey: 'credit_fairness',
        count: 180,
        evalCount: 120,
        skewProfile: 'iid',
        seed: 77
    });

    const trained = mlpTrainEpochs({
        spec: part.spec,
        weights: part.initialWeights,
        samples: part.train,
        epochs: 20,
        lr: 0.1,
        seed: 77
    });

    assert.ok(trained.epochLosses[trained.epochLosses.length - 1] < trained.epochLosses[0]);

    const evalRes = mlpEvaluate(part.spec, trained.weights, part.evalSet);
    assert.ok(evalRes.accuracy >= 0.72, `Expected Credit MLP accuracy >= 0.72, got ${evalRes.accuracy}`);

    const fairness = computeGroupFairness(evalRes.predictions);
    assert.ok(fairness.group0.count > 0 && fairness.group1.count > 0);
    assert.ok(fairness.demographicParityDiff >= 0 && fairness.demographicParityDiff <= 1);
    assert.ok(fairness.equalizedOddsDiff >= 0 && fairness.equalizedOddsDiff <= 1);
});

test('8x8 Digits MLP converges on real 8x8 digit patterns', () => {
    const part = buildDatasetPartition({
        datasetKey: 'digits_mlp',
        count: 200,
        evalCount: 100,
        skewProfile: 'iid',
        seed: 101
    });

    const trained = mlpTrainEpochs({
        spec: part.spec,
        weights: part.initialWeights,
        samples: part.train,
        epochs: 25,
        lr: 0.15,
        seed: 101
    });

    const evalRes = mlpEvaluate(part.spec, trained.weights, part.evalSet);
    assert.ok(evalRes.accuracy >= 0.75, `Expected 8x8 Digits accuracy >= 0.75, got ${evalRes.accuracy}`);
});

test('DP clipping bounds update norm and RDP accountant increases monotonically', () => {
    const oldW = [0, 0, 0, 0];
    const largeNewW = [10, 10, 10, 10]; // delta norm = 20
    const clipped = clipAndNoiseUpdate({
        oldWeights: oldW,
        newWeights: largeNewW,
        clipNorm: 1.0,
        noiseMultiplier: 0.0,
        rng: createRng(1)
    });
    assert.equal(clipped.wasClipped, true);
    assert.ok(clipped.clippedNorm <= 1.0001);

    const accLowNoise = createRdpAccountant({ delta: 1e-5 });
    const accHighNoise = createRdpAccountant({ delta: 1e-5 });
    const r1 = accLowNoise.step({ noiseMultiplier: 0.5, sampleRate: 1.0 });
    const r2 = accLowNoise.step({ noiseMultiplier: 0.5, sampleRate: 1.0 });
    const h1 = accHighNoise.step({ noiseMultiplier: 1.5, sampleRate: 1.0 });

    assert.ok(r2.epsilon > r1.epsilon, 'Epsilon must increase over rounds');
    assert.ok(h1.epsilon < r1.epsilon, 'Higher noise multiplier must yield lower epsilon');
});

test('Byzantine robustness: Krum and Median outperform FedAvg under Byzantine poisoning', () => {
    const part = buildDatasetPartition({
        datasetKey: 'credit_fairness',
        count: 160,
        evalCount: 100,
        skewProfile: 'iid',
        seed: 55
    });

    // Warm up 1 honest round first
    const warmup = runSimulatedCohortRound({
        datasetKey: 'credit_fairness',
        spec: part.spec,
        globalWeights: part.initialWeights,
        evalSet: part.evalSet,
        method: 'fedavg',
        epochs: 10,
        lr: 0.1,
        attackerMode: 'honest',
        roundSeed: 10
    });

    let wFedAvg = warmup.weights;
    let wKrum = warmup.weights;
    let wMedian = warmup.weights;
    let fedavgAttacked;
    let krumAttacked;
    let medianAttacked;

    for (let r = 0; r < 4; r++) {
        fedavgAttacked = runSimulatedCohortRound({
            datasetKey: 'credit_fairness',
            spec: part.spec,
            globalWeights: wFedAvg,
            evalSet: part.evalSet,
            method: 'fedavg',
            epochs: 10,
            lr: 0.1,
            attackerMode: 'gaussian_poison',
            roundSeed: 50 + r * 11
        });
        wFedAvg = fedavgAttacked.weights;

        krumAttacked = runSimulatedCohortRound({
            datasetKey: 'credit_fairness',
            spec: part.spec,
            globalWeights: wKrum,
            evalSet: part.evalSet,
            method: 'krum',
            epochs: 10,
            lr: 0.1,
            attackerMode: 'gaussian_poison',
            roundSeed: 50 + r * 11
        });
        wKrum = krumAttacked.weights;

        medianAttacked = runSimulatedCohortRound({
            datasetKey: 'credit_fairness',
            spec: part.spec,
            globalWeights: wMedian,
            evalSet: part.evalSet,
            method: 'median',
            epochs: 10,
            lr: 0.1,
            attackerMode: 'gaussian_poison',
            roundSeed: 50 + r * 11
        });
        wMedian = medianAttacked.weights;
    }

    assert.ok(krumAttacked.rejectedUsers.includes('Node-E (gaussian_poison)'), 'Krum must reject the Byzantine poisoner');
    assert.ok(
        krumAttacked.evalAccuracy > fedavgAttacked.evalAccuracy + 0.05 &&
        krumAttacked.evalLoss < fedavgAttacked.evalLoss,
        `Expected Krum (acc=${krumAttacked.evalAccuracy}, loss=${krumAttacked.evalLoss}) to outperform FedAvg (acc=${fedavgAttacked.evalAccuracy}, loss=${fedavgAttacked.evalLoss})`
    );
    assert.ok(
        medianAttacked.evalAccuracy > fedavgAttacked.evalAccuracy + 0.05 &&
        medianAttacked.evalLoss < fedavgAttacked.evalLoss,
        `Expected Median (acc=${medianAttacked.evalAccuracy}, loss=${medianAttacked.evalLoss}) to outperform FedAvg (acc=${fedavgAttacked.evalAccuracy}, loss=${fedavgAttacked.evalLoss})`
    );
});

test('MIA privacy audit produces valid ROC-AUC and detects overfitting leakage', () => {
    const part = buildDatasetPartition({
        datasetKey: 'credit_fairness',
        count: 60,
        evalCount: 60,
        skewProfile: 'iid',
        seed: 303
    });

    const overfit = mlpTrainEpochs({
        spec: part.spec,
        weights: part.initialWeights,
        samples: part.train,
        epochs: 60,
        lr: 0.25,
        l2: 0,
        seed: 303
    });

    const mia = runMembershipInferenceAudit({
        evaluateOneLoss: (sample) => mlpSampleLoss(part.spec, overfit.weights, sample),
        memberSamples: part.train,
        nonMemberSamples: part.evalSet
    });

    assert.ok(mia.aucRoc >= 0 && mia.aucRoc <= 1);
    assert.ok(mia.miaAccuracy >= 0 && mia.miaAccuracy <= 1);
    assert.ok(mia.memberAvgLoss <= mia.nonMemberAvgLoss, 'Overfit model should have lower member loss');
    assert.ok(mia.aucRoc > 0.52, `Expected AUC > 0.52 for overfit model, got ${mia.aucRoc}`);
});

test('Ed25519 identity signing & hash-chained audit ledger detect tampering', () => {
    const id = createNodeIdentity();
    const payload = { msgId: 'm1', sender: 'Prof', eventType: 'fl_global', payload: { round: 1, b: 2, a: 1 } };
    const sig = id.signPayload(payload);

    // Key ordering invariance via canonicalStringify
    const reordered = { payload: { a: 1, b: 2, round: 1 }, eventType: 'fl_global', sender: 'Prof', msgId: 'm1' };
    assert.equal(verifySignature(reordered, sig, id.publicKeyB64), true);

    const tampered = { ...payload, payload: { round: 99, b: 2, a: 1 } };
    assert.equal(verifySignature(tampered, sig, id.publicKeyB64), false);

    const ledger = createAuditLedger();
    ledger.append({ type: 'ROUND_START', actor: 'Prof', data: { round: 1 } });
    ledger.append({ type: 'ROUND_END', actor: 'Prof', data: { round: 1, acc: 0.85 } });
    assert.equal(ledger.verifyChain().valid, true);

    // Mutating entry 0 breaks verification at index 0
    const entries = ledger.getEntries();
    entries[0].data.round = 999;
    // Also test internal tampering by appending & mutating direct object reference check:
    const ledger2 = createAuditLedger();
    const e0 = ledger2.append({ type: 'A', actor: 'x', data: { v: 1 } });
    ledger2.append({ type: 'B', actor: 'x', data: { v: 2 } });
    e0.data.v = 999; // e0 is a direct reference stored in ledger2
    const check = ledger2.verifyChain();
    assert.equal(check.valid, false);
    assert.equal(check.brokenIndex, 0);
});

test('Live 2-node mesh rejects forged/tampered P2P broadcast and exposes audit ledger endpoint', async () => {
    const nodeA = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });
    const nodeB = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1', localIp: '127.0.0.1' });

    const receivedAtB = [];
    let uiB = null;
    let roguePeer = null;

    try {
        uiB = await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${nodeB.port}/local-api?token=${encodeURIComponent(nodeB.sessionToken)}`);
            ws.on('message', (raw) => receivedAtB.push(JSON.parse(raw.toString('utf8'))));
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });

        // Connect rogue P2P peer directly to nodeB and send an invalid signature
        roguePeer = new WebSocket(`ws://127.0.0.1:${nodeB.port}/p2p`);
        await new Promise((resolve, reject) => {
            roguePeer.once('open', () => {
                roguePeer.send(JSON.stringify({
                    type: 'handshake',
                    fromIp: '127.0.0.1',
                    fromPort: nodeA.port
                }));
                roguePeer.send(JSON.stringify({
                    type: 'mesh-broadcast',
                    msgId: 'forged-1',
                    ttl: 4,
                    sender: 'Attacker',
                    eventType: 'chat',
                    payload: { user: 'Attacker', msg: 'forged payload' },
                    senderPubKey: 'invalid-key',
                    signature: 'bad-sig'
                }));
                setTimeout(resolve, 150);
            });
            roguePeer.once('error', reject);
        });

        const forgedDelivered = receivedAtB.some((m) => m.type === 'RECV_MSG' && m.payload?.msg === 'forged payload');
        assert.equal(forgedDelivered, false);
        assert.equal(nodeB.mesh.getStatus().rejectedTamperedCount, 1);

        // Verify /api/audit-ledger requires token and returns valid chain
        const unauth = await fetch(`http://127.0.0.1:${nodeA.port}/api/audit-ledger`);
        assert.equal(unauth.status, 403);

        nodeA.ledger.append({ type: 'TEST_EVENT', actor: 'Prof', data: { ok: true } });
        const ledgerRes = await fetch(`http://127.0.0.1:${nodeA.port}/api/audit-ledger`, {
            headers: { 'X-Pixels-Token': nodeA.sessionToken }
        });
        assert.equal(ledgerRes.status, 200);
        const ledgerData = await ledgerRes.json();
        assert.equal(ledgerData.verification.valid, true);
        assert.equal(ledgerData.entries.length, 1);
    } finally {
        roguePeer?.close();
        uiB?.close();
        await Promise.all([nodeA.close(), nodeB.close()]);
    }
});
