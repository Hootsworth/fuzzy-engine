import { state } from './state.js';
import { el } from './dom.js';
import { sendLocal, sendMeshEvent } from './network.js';
import { DATASET_CATALOG, buildDatasetPartition } from './datasets.js';
import { createRdpAccountant } from './dpAccountant.js';
import { aggregateUpdates } from './aggregators.js';
import { runMembershipInferenceAudit } from './privacyAudit.js';
import {
    runUnifiedLocalTrain,
    evaluateUnifiedModel,
    evaluateUnifiedSampleLoss,
    runSimulatedCohortRound
} from './flMath.js';

const rdpAccountant = createRdpAccountant({ delta: 1e-5 });

function setStepState(activeStep) {
    for (let i = 1; i <= 4; i++) {
        const node = document.getElementById(`fl-step-${i}`);
        if (!node) continue;
        node.classList.remove('active', 'completed');
        if (i < activeStep) node.classList.add('completed');
        else if (i === activeStep) node.classList.add('active');
    }
}

export function renderFlLog(text) {
    const logBox = document.getElementById('fl-log');
    if (!logBox) return;
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const entry = el('div', { className: 'fl-update' }, [
        text,
        el('small', { textContent: time })
    ]);
    logBox.prepend(entry);
}

export function drawLossChart() {
    const canvas = document.getElementById('flLossCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = canvas.parentElement.clientWidth || 400;
    canvas.height = canvas.parentElement.clientHeight || 180;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const losses = state.flModel.lossHistory;
    const accs = state.flModel.accuracyHistory;
    if (losses.length === 0) {
        ctx.fillStyle = '#8b949e';
        ctx.font = '500 12px Inter, system-ui, sans-serif';
        ctx.fillText('No training data yet. Train locally or run a 5-Node Cohort Round to plot Loss & Accuracy.', 20, canvas.height / 2);
        return;
    }

    const padX = 20;
    const padTop = 34;
    const padBottom = 18;
    const plotW = Math.max(canvas.width - padX * 2, 10);
    const plotH = Math.max(canvas.height - padTop - padBottom, 10);

    // Subtle VoltAgent hairline gridlines
    ctx.strokeStyle = 'rgba(61, 58, 57, 0.65)';
    ctx.lineWidth = 1;
    [0.25, 0.5, 0.75].forEach((frac) => {
        const gy = padTop + frac * plotH;
        ctx.beginPath();
        ctx.moveTo(padX, gy);
        ctx.lineTo(padX + plotW, gy);
        ctx.stroke();
    });

    const maxLoss = Math.max(...losses, 0.5);
    const minLoss = Math.min(...losses, 0);
    const lossRange = Math.max(maxLoss - minLoss, 1e-6);

    ctx.beginPath();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    losses.forEach((loss, i) => {
        const x = padX + (losses.length === 1 ? plotW / 2 : (i / (losses.length - 1)) * plotW);
        const y = padTop + (1 - (loss - minLoss) / lossRange) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.stroke();

    const validAccs = accs.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (validAccs.length > 0) {
        ctx.beginPath();
        ctx.strokeStyle = '#00d992';
        ctx.lineWidth = 2.5;
        accs.forEach((acc, i) => {
            if (typeof acc !== 'number') return;
            const x = padX + (accs.length === 1 ? plotW / 2 : (i / (accs.length - 1)) * plotW);
            const y = padTop + (1 - Math.min(1, Math.max(0, acc))) * plotH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();
    }
}

export function updateFlUI() {
    const meta = DATASET_CATALOG[state.flDatasetKey] || DATASET_CATALOG.credit_fairness;
    const isHost = state.role === 'professor';
    const m = state.flModel;

    const roundEl = document.getElementById('fl-round');
    if (roundEl) roundEl.textContent = String(m.round);

    const accEl = document.getElementById('fl-metric-accuracy');
    if (accEl) {
        if (typeof m.accuracy === 'number') {
            accEl.textContent = `${(m.accuracy * 100).toFixed(1)}%`;
        } else if (typeof m.loss === 'number') {
            accEl.textContent = `MSE ${m.loss}`;
        } else {
            accEl.textContent = '--';
        }
    }

    const lossSubEl = document.getElementById('fl-metric-loss-sub');
    if (lossSubEl) {
        lossSubEl.textContent = m.loss !== null ? `${meta.lossLabel}: ${m.loss}` : `${meta.lossLabel}: --`;
    }

    const privEl = document.getElementById('fl-metric-privacy');
    const privSubEl = document.getElementById('fl-metric-privacy-sub');
    if (privEl && privSubEl) {
        const p = m.privacy;
        privEl.textContent = p.rounds > 0 ? `ε = ${p.epsilon}` : 'ε = 0.00';
        const miaText = m.mia ? ` · MIA AUC ${m.mia.aucRoc} (${m.mia.riskLevel})` : ` · δ=1e-5 (${p.status})`;
        privSubEl.textContent = `Rounds: ${p.rounds}${miaText}`;
    }

    const fairEl = document.getElementById('fl-metric-fairness');
    const fairSubEl = document.getElementById('fl-metric-fairness-sub');
    if (fairEl && fairSubEl) {
        if (m.fairness) {
            fairEl.textContent = `DPD ${m.fairness.demographicParityDiff}`;
            fairSubEl.textContent = `EOD ${m.fairness.equalizedOddsDiff} (G0 ${(m.fairness.group0.accuracy * 100).toFixed(0)}% / G1 ${(m.fairness.group1.accuracy * 100).toFixed(0)}%)`;
        } else {
            fairEl.textContent = meta.hasFairness ? '--' : 'N/A';
            fairSubEl.textContent = meta.hasFairness ? 'Run round to evaluate groups' : 'Select Credit dataset for DPD/EOD';
        }
    }

    const trustEl = document.getElementById('fl-metric-trust');
    const trustSubEl = document.getElementById('fl-metric-trust-sub');
    if (trustEl && trustSubEl) {
        const rejected = m.rejectedUsers?.length || 0;
        const tampered = state.nodeStatus?.rejectedTamperedCount || 0;
        trustEl.textContent = `${rejected} / ${tampered}`;
        trustSubEl.textContent = `Byzantine dropped / Tampered sigs`;
    }

    const roleChip = document.getElementById('fl-role-chip');
    if (roleChip) roleChip.textContent = isHost ? 'Professor / Aggregator' : 'Student Node';

    const sampleChip = document.getElementById('fl-sample-label');
    if (sampleChip) {
        const queued = Object.keys(state.flClientUpdates).length;
        sampleChip.textContent = `${state.flLocalSamples.length} Private · ${queued} Queued`;
    }

    const aggBtn = document.getElementById('flAggregateBtn');
    if (aggBtn) {
        aggBtn.disabled = !isHost;
        aggBtn.title = isHost ? 'Aggregate queued peer updates' : 'Only the Professor / Host node can aggregate rounds';
    }
}

function getHyperparams() {
    const epochs = parseInt(document.getElementById('fl-param-epochs')?.value || '6', 10);
    const lr = parseFloat(document.getElementById('fl-param-lr')?.value || '0.08');
    const dpEnabled = Boolean(document.getElementById('fl-param-dp')?.checked);
    const clipNorm = parseFloat(document.getElementById('fl-param-clip')?.value || '1.0');
    const noiseMultiplier = parseFloat(document.getElementById('fl-param-sigma')?.value || '0.5');
    return { epochs, lr, dpEnabled, clipNorm, noiseMultiplier };
}

export function initFlDataset(datasetKey) {
    const meta = DATASET_CATALOG[datasetKey];
    if (!meta) return;

    state.flDatasetKey = datasetKey;
    document.querySelectorAll('.fl-dataset-card').forEach((card) => {
        card.classList.toggle('active', card.dataset.flDataset === datasetKey);
    });

    const lbl = document.getElementById('fl-dataset-label');
    if (lbl) lbl.textContent = `Dataset Path: ${meta.name}`;

    const partition = buildDatasetPartition({
        datasetKey,
        count: 160,
        evalCount: 100,
        skewProfile: state.flSkewProfile,
        seed: 42 + state.flSkewProfile.length * 13
    });

    state.flSpec = partition.spec;
    state.flLocalSamples = partition.train;
    state.flEvalSamples = partition.evalSet;
    state.flClientUpdates = {};
    rdpAccountant.reset();

    const initEval = evaluateUnifiedModel({
        datasetKey,
        spec: partition.spec,
        weights: partition.initialWeights,
        samples: partition.evalSet
    });

    state.flModel = {
        weights: partition.initialWeights,
        round: 0,
        loss: initEval.loss,
        accuracy: initEval.accuracy,
        lossHistory: [],
        accuracyHistory: [],
        fairness: initEval.fairness,
        privacy: rdpAccountant.getEpsilon(),
        mia: null,
        lastDiagnostics: [],
        rejectedUsers: []
    };

    const lrInput = document.getElementById('fl-param-lr');
    const lrVal = document.getElementById('fl-val-lr');
    if (lrInput && lrVal) {
        lrInput.min = String(meta.lrMin);
        lrInput.max = String(meta.lrMax);
        lrInput.step = String(meta.lrStep);
        lrInput.value = String(meta.defaultLr);
        lrVal.textContent = String(meta.defaultLr);
    }

    setStepState(1);
    updateFlUI();
    drawLossChart();
    renderFlLog(`Loaded "${meta.name}" (${partition.train.length} local train, ${partition.evalSet.length} balanced eval, skew=${state.flSkewProfile}).`);
}

export function trainLocalModel() {
    const { epochs, lr, dpEnabled, clipNorm, noiseMultiplier } = getHyperparams();
    const mu = state.flAggregator === 'fedprox' ? 0.05 : 0;

    try {
        const result = runUnifiedLocalTrain({
            datasetKey: state.flDatasetKey,
            spec: state.flSpec,
            samples: state.flLocalSamples,
            weights: state.flModel.weights,
            globalWeights: state.flModel.weights,
            epochs,
            lr,
            mu,
            dpEnabled,
            clipNorm,
            noiseMultiplier,
            attackMode: state.flAttackMode,
            seed: 100 + state.flModel.round * 17
        });

        state.flModel.weights = result.weights;
        state.flModel.loss = result.loss;
        state.flModel.accuracy = result.accuracy;
        state.flModel.fairness = result.fairness;
        state.flModel.lossHistory.push(...result.epochLosses);
        for (let i = 0; i < result.epochLosses.length; i++) {
            state.flModel.accuracyHistory.push(result.accuracy);
        }

        if (dpEnabled) {
            state.flModel.privacy = rdpAccountant.step({ noiseMultiplier, sampleRate: 1.0 });
        }

        const updatePayload = {
            user: state.username || 'local',
            datasetKey: state.flDatasetKey,
            samples: state.flLocalSamples.length,
            weights: result.weights,
            loss: result.loss,
            accuracy: result.accuracy,
            round: state.flModel.round
        };

        state.flClientUpdates[updatePayload.user] = updatePayload;
        sendMeshEvent('fl_update', updatePayload);

        updateFlUI();
        drawLossChart();
        setStepState(3);

        const dpTag = dpEnabled
            ? ` [DP: C=${clipNorm}, σ=${noiseMultiplier}, ε=${state.flModel.privacy.epsilon}]`
            : '';
        const atkTag = state.flAttackMode !== 'honest' ? ` [Behavior: ${state.flAttackMode}]` : '';
        renderFlLog(`Trained ${epochs} epochs (Loss: ${result.loss}${result.accuracy !== null ? `, Acc: ${(result.accuracy * 100).toFixed(1)}%` : ''})${dpTag}${atkTag}. Broadcasted signed update.`);
    } catch (err) {
        renderFlLog(`Training error: ${err.message}`);
    }
}

export function receiveFederatedUpdate(payload) {
    if (!payload || typeof payload.user !== 'string') return;
    state.flClientUpdates[payload.user] = payload;
    updateFlUI();
    renderFlLog(`Verified Ed25519 update from "${payload.user}" (${payload.datasetKey}, samples=${payload.samples}, loss=${payload.loss}).`);
}

export function aggregateFederatedRound() {
    if (state.role !== 'professor') {
        renderFlLog('Only the Professor / Host node can aggregate a global round.');
        return;
    }

    const updates = Object.values(state.flClientUpdates);
    const agg = aggregateUpdates({
        method: state.flAggregator,
        globalWeights: state.flModel.weights,
        updates,
        expectedDatasetKey: state.flDatasetKey,
        numByzantine: 1
    });

    if (!agg.weights) {
        renderFlLog('No valid matching updates queued. Train locally or wait for peer updates first.');
        return;
    }

    const evalRes = evaluateUnifiedModel({
        datasetKey: state.flDatasetKey,
        spec: state.flSpec,
        weights: agg.weights,
        samples: state.flEvalSamples
    });

    state.flModel.weights = agg.weights;
    state.flModel.round += 1;
    state.flModel.loss = evalRes.loss;
    state.flModel.accuracy = evalRes.accuracy;
    state.flModel.fairness = evalRes.fairness;
    state.flModel.lastDiagnostics = agg.diagnostics;
    state.flModel.rejectedUsers = agg.rejectedUsers;
    state.flClientUpdates = {};

    updateFlUI();
    drawLossChart();
    setStepState(4);

    sendMeshEvent('fl_global', {
        datasetKey: state.flDatasetKey,
        round: state.flModel.round,
        weights: agg.weights,
        method: state.flAggregator,
        rejectedUsers: agg.rejectedUsers,
        sender: state.username,
        senderRole: state.role
    });

    const dropMsg = agg.rejectedUsers.length > 0 ? ` Rejected outliers: ${agg.rejectedUsers.join(', ')}.` : '';
    renderFlLog(`[FEDAVG] ${state.flAggregator.toUpperCase()} Round ${state.flModel.round} complete (${agg.participantCount} nodes, eval loss=${evalRes.loss}${evalRes.accuracy !== null ? `, acc=${(evalRes.accuracy * 100).toFixed(1)}%` : ''}).${dropMsg}`);
}

export function simulateCohortRound() {
    const { epochs, lr, dpEnabled, clipNorm, noiseMultiplier } = getHyperparams();
    const res = runSimulatedCohortRound({
        datasetKey: state.flDatasetKey,
        spec: state.flSpec,
        globalWeights: state.flModel.weights,
        evalSet: state.flEvalSamples,
        method: state.flAggregator,
        epochs,
        lr,
        dpEnabled,
        clipNorm,
        noiseMultiplier,
        attackerMode: state.flAttackMode,
        roundSeed: 200 + state.flModel.round * 43
    });

    state.flModel.weights = res.weights;
    state.flModel.round += 1;
    state.flModel.loss = res.evalLoss;
    state.flModel.accuracy = res.evalAccuracy;
    state.flModel.fairness = res.fairness;
    state.flModel.lastDiagnostics = res.diagnostics;
    state.flModel.rejectedUsers = res.rejectedUsers;
    state.flModel.lossHistory.push(res.evalLoss);
    state.flModel.accuracyHistory.push(res.evalAccuracy);

    if (dpEnabled) {
        state.flModel.privacy = rdpAccountant.step({ noiseMultiplier, sampleRate: 1.0 });
    }

    sendLocal({
        type: 'LOG_AUDIT',
        entry: {
            type: 'COHORT_SIM_ROUND',
            data: {
                datasetKey: state.flDatasetKey,
                method: state.flAggregator,
                attackerMode: state.flAttackMode,
                round: state.flModel.round,
                evalLoss: res.evalLoss,
                evalAccuracy: res.evalAccuracy,
                rejectedUsers: res.rejectedUsers
            }
        }
    });

    updateFlUI();
    drawLossChart();
    setStepState(4);

    const dropMsg = res.rejectedUsers.length > 0 ? ` Dropped: ${res.rejectedUsers.join(', ')}.` : '';
    const fairMsg = res.fairness ? ` DPD=${res.fairness.demographicParityDiff}, EOD=${res.fairness.equalizedOddsDiff}.` : '';
    renderFlLog(`[COHORT] 5-Node Round ${state.flModel.round} [${state.flAggregator}, atk=${state.flAttackMode}]: Loss=${res.evalLoss}${res.evalAccuracy !== null ? `, Acc=${(res.evalAccuracy * 100).toFixed(1)}%` : ''}.${fairMsg}${dropMsg}`);
}

export function runMiaAudit() {
    try {
        const res = runMembershipInferenceAudit({
            evaluateOneLoss: (sample) => evaluateUnifiedSampleLoss({
                datasetKey: state.flDatasetKey,
                spec: state.flSpec,
                weights: state.flModel.weights,
                sample
            }),
            memberSamples: state.flLocalSamples,
            nonMemberSamples: state.flEvalSamples
        });

        state.flModel.mia = res;
        updateFlUI();

        sendLocal({
            type: 'LOG_AUDIT',
            entry: {
                type: 'MIA_PRIVACY_AUDIT',
                data: {
                    datasetKey: state.flDatasetKey,
                    round: state.flModel.round,
                    ...res
                }
            }
        });

        renderFlLog(`[MIA AUDIT] ROC-AUC=${res.aucRoc}, Attack Acc=${(res.miaAccuracy * 100).toFixed(1)}%, Risk=${res.riskLevel} (Member avg loss ${res.memberAvgLoss} vs Non-member ${res.nonMemberAvgLoss}).`);
    } catch (err) {
        renderFlLog(`MIA audit failed: ${err.message}`);
    }
}

export function receiveGlobalModel(payload) {
    if (!payload || payload.datasetKey !== state.flDatasetKey) return;
    if (payload.senderRole && payload.senderRole !== 'professor') return;
    if (!Array.isArray(payload.weights)) return;

    state.flModel.round = Number(payload.round) || state.flModel.round + 1;
    state.flModel.weights = payload.weights.slice();
    state.flModel.rejectedUsers = payload.rejectedUsers || [];

    const evalRes = evaluateUnifiedModel({
        datasetKey: state.flDatasetKey,
        spec: state.flSpec,
        weights: state.flModel.weights,
        samples: state.flEvalSamples
    });
    state.flModel.loss = evalRes.loss;
    state.flModel.accuracy = evalRes.accuracy;
    state.flModel.fairness = evalRes.fairness;
    state.flClientUpdates = {};

    updateFlUI();
    drawLossChart();
    setStepState(4);
    renderFlLog(`Synced Global Model (Round ${state.flModel.round}, ${payload.method || 'fedavg'}) from "${payload.sender || 'Host'}". Eval Loss: ${evalRes.loss}.`);
}

export function resetFederatedLab() {
    initFlDataset(state.flDatasetKey);
    renderFlLog('Federated Lab reset to Round 0 and privacy accountant cleared.');
}

export function initFederatedLab() {
    document.querySelectorAll('.fl-dataset-card[data-fl-dataset]').forEach((card) => {
        card.addEventListener('click', () => {
            initFlDataset(card.dataset.flDataset);
        });
    });

    document.getElementById('fl-param-aggregator')?.addEventListener('change', (e) => {
        state.flAggregator = e.target.value;
    });
    document.getElementById('fl-param-attack')?.addEventListener('change', (e) => {
        state.flAttackMode = e.target.value;
    });
    document.getElementById('fl-param-skew')?.addEventListener('change', (e) => {
        state.flSkewProfile = e.target.value;
        initFlDataset(state.flDatasetKey);
    });

    const bindSlider = (id, labelId, suffix = '') => {
        const input = document.getElementById(id);
        const lbl = document.getElementById(labelId);
        if (input && lbl) {
            input.addEventListener('input', () => {
                lbl.textContent = `${input.value}${suffix}`;
            });
        }
    };
    bindSlider('fl-param-epochs', 'fl-val-epochs');
    bindSlider('fl-param-lr', 'fl-val-lr');
    bindSlider('fl-param-clip', 'fl-val-clip');
    bindSlider('fl-param-sigma', 'fl-val-sigma');

    const dpInput = document.getElementById('fl-param-dp');
    const dpVal = document.getElementById('fl-val-dp');
    if (dpInput && dpVal) {
        dpInput.addEventListener('change', () => {
            dpVal.textContent = dpInput.checked ? 'On' : 'Off';
        });
    }

    document.getElementById('flTrainBtn')?.addEventListener('click', trainLocalModel);
    document.getElementById('flAggregateBtn')?.addEventListener('click', aggregateFederatedRound);
    document.getElementById('flCohortBtn')?.addEventListener('click', simulateCohortRound);
    document.getElementById('flMiaBtn')?.addEventListener('click', runMiaAudit);
    document.getElementById('flResetBtn')?.addEventListener('click', resetFederatedLab);

    initFlDataset('credit_fairness');
}
