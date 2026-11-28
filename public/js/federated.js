import { state } from './state.js';
import { el } from './dom.js';
import { sendMeshEvent } from './network.js';
import {
    FL_DATASETS,
    generateDataset,
    trainLocalEpochs,
    aggregateFedAvg,
    evaluateLoss
} from './flMath.js';

function setStepState(activeStep) {
    for (let i = 1; i <= 4; i++) {
        const node = document.getElementById(`fl-step-${i}`);
        if (!node) continue;
        node.classList.remove('active', 'completed');
        if (i < activeStep) {
            node.classList.add('completed');
        } else if (i === activeStep) {
            node.classList.add('active');
        }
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

    const history = state.flModel.lossHistory;
    if (history.length === 0) {
        ctx.fillStyle = 'rgba(26,26,26,0.45)';
        ctx.font = 'bold 12px sans-serif';
        ctx.fillText('No training loss data yet. Click "Train + Share Update" to plot per-epoch loss.', 20, canvas.height / 2);
        return;
    }

    const padX = 20;
    const padTop = 34;
    const padBottom = 18;
    const plotW = Math.max(canvas.width - padX * 2, 10);
    const plotH = Math.max(canvas.height - padTop - padBottom, 10);

    const maxLoss = Math.max(...history, 0.5);
    const minLoss = Math.min(...history, 0);
    const range = Math.max(maxLoss - minLoss, 1e-6);

    ctx.beginPath();
    ctx.strokeStyle = '#ff90e8';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    history.forEach((loss, i) => {
        const x = padX + (history.length === 1 ? plotW / 2 : (i / (history.length - 1)) * plotW);
        const y = padTop + (1 - (loss - minLoss) / range) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.stroke();
}

export function updateFlUI() {
    const meta = FL_DATASETS[state.flDatasetKey] || FL_DATASETS.salary;
    const isHost = state.role === 'professor';

    const roundEl = document.getElementById('fl-round');
    if (roundEl) roundEl.textContent = String(state.flModel.round);

    const weightLabelEl = document.getElementById('fl-weight-label');
    if (weightLabelEl) weightLabelEl.textContent = meta.weightLabel;

    const weightEl = document.getElementById('fl-weight');
    if (weightEl) {
        const p = state.flModel.params;
        if (state.flDatasetKey === 'churn') {
            weightEl.textContent = `${Number(p.w1 ?? 0).toFixed(2)}, ${Number(p.w2 ?? 0).toFixed(2)}`;
        } else {
            weightEl.textContent = Number(p.w ?? 0).toFixed(4);
        }
    }

    const biasEl = document.getElementById('fl-bias');
    if (biasEl) biasEl.textContent = Number(state.flModel.params.b ?? 0).toFixed(4);

    const lossLabelEl = document.getElementById('fl-loss-label');
    if (lossLabelEl) lossLabelEl.textContent = meta.lossLabel;

    const lossEl = document.getElementById('fl-loss');
    if (lossEl) lossEl.textContent = state.flModel.loss !== null ? String(state.flModel.loss) : '--';

    const roleChip = document.getElementById('fl-role-chip');
    if (roleChip) roleChip.textContent = isHost ? 'Professor / Aggregator' : 'Student Node';

    const sampleChip = document.getElementById('fl-sample-label');
    if (sampleChip) sampleChip.textContent = `${state.flLocalSamples.length} Private Samples`;

    const trainBtn = document.getElementById('flTrainBtn');
    if (trainBtn) trainBtn.disabled = !meta.implemented;

    const aggBtn = document.getElementById('flAggregateBtn');
    if (aggBtn) {
        aggBtn.disabled = !isHost || !meta.implemented;
        aggBtn.title = isHost ? 'Run weighted FedAvg across received updates' : 'Only the Professor / Host node can aggregate rounds';
    }
}

export function initFlDataset(datasetKey) {
    const meta = FL_DATASETS[datasetKey];
    if (!meta) return;

    state.flDatasetKey = datasetKey;
    document.querySelectorAll('.fl-dataset-card').forEach((card) => {
        card.classList.toggle('active', card.id === `dataset-card-${datasetKey}`);
    });

    const lbl = document.getElementById('fl-dataset-label');
    if (lbl) lbl.textContent = `Dataset Path: ${meta.name}`;

    state.flClientUpdates = {};
    const { samples, initialParams } = generateDataset(datasetKey, 100);
    state.flLocalSamples = samples;
    state.flModel = {
        params: initialParams,
        round: 0,
        loss: null,
        lossHistory: []
    };

    const lrInput = document.getElementById('fl-param-lr');
    const lrVal = document.getElementById('fl-val-lr');
    if (lrInput && lrVal) {
        if (datasetKey === 'churn') {
            lrInput.min = '0.01';
            lrInput.max = '0.30';
            lrInput.step = '0.01';
            lrInput.value = '0.10';
            lrVal.textContent = '0.10';
        } else {
            lrInput.min = '0.002';
            lrInput.max = '0.025';
            lrInput.step = '0.001';
            lrInput.value = '0.01';
            lrVal.textContent = '0.01';
        }
    }

    setStepState(1);
    updateFlUI();
    drawLossChart();

    if (!meta.implemented) {
        renderFlLog('8x8 Digit Pattern Neural Net is scheduled for Phase 2 (TF.js / PyTorch runtime). Select Salary or Churn to train.');
    } else {
        renderFlLog(`Loaded Dataset Path: ${meta.name} (${samples.length} private local samples).`);
    }
}

export function trainLocalModel() {
    const epochsInput = document.getElementById('fl-param-epochs');
    const lrInput = document.getElementById('fl-param-lr');
    const dpInput = document.getElementById('fl-param-dp');

    const epochs = epochsInput ? parseInt(epochsInput.value, 10) : 5;
    const lr = lrInput ? parseFloat(lrInput.value) : 0.01;
    const addNoise = dpInput ? dpInput.checked : false;

    try {
        const result = trainLocalEpochs({
            datasetKey: state.flDatasetKey,
            samples: state.flLocalSamples,
            params: state.flModel.params,
            epochs,
            lr,
            addNoise
        });

        state.flModel.params = result.params;
        state.flModel.loss = result.loss;
        state.flModel.lossHistory.push(...result.epochLosses);

        const updatePayload = {
            user: state.username,
            datasetKey: state.flDatasetKey,
            samples: state.flLocalSamples.length,
            params: result.params,
            loss: result.loss,
            round: state.flModel.round
        };

        // Include our own node update so FedAvg never drops the host's training
        state.flClientUpdates[state.username] = updatePayload;
        sendMeshEvent('fl_update', updatePayload);

        updateFlUI();
        drawLossChart();
        setStepState(3);

        const noiseTag = addNoise ? (result.clipped ? ' [L2 clipped + Gaussian noise]' : ' [Gaussian noise]') : '';
        renderFlLog(`Local node trained ${epochs} epochs (Loss: ${result.loss})${noiseTag}. Broadcasted update to mesh.`);
    } catch (err) {
        renderFlLog(`Training error: ${err.message}`);
    }
}

export function receiveFederatedUpdate(payload) {
    if (!payload || typeof payload.user !== 'string') return;
    state.flClientUpdates[payload.user] = payload;
    renderFlLog(`Received FL update from "${payload.user}" (${payload.datasetKey}, Samples: ${payload.samples}, Loss: ${payload.loss}).`);
}

export function aggregateFederatedRound() {
    if (state.role !== 'professor') {
        renderFlLog('Only the Professor / Host node can aggregate a global round.');
        return;
    }

    const agg = aggregateFedAvg(state.flClientUpdates, state.flDatasetKey);
    if (!agg.params) {
        renderFlLog('No valid matching updates in queue. Train locally or wait for student updates first.');
        return;
    }

    state.flModel.params = agg.params;
    state.flModel.round += 1;
    state.flModel.loss = evaluateLoss(state.flDatasetKey, state.flLocalSamples, agg.params);
    state.flClientUpdates = {};

    updateFlUI();
    drawLossChart();
    setStepState(4);

    const globalPayload = {
        datasetKey: state.flDatasetKey,
        round: state.flModel.round,
        params: state.flModel.params,
        sender: state.username,
        senderRole: state.role
    };

    sendMeshEvent('fl_global', globalPayload);

    const rejectedMsg = agg.rejectedCount > 0 ? ` (${agg.rejectedCount} mismatched update(s) skipped)` : '';
    renderFlLog(`⚡ FedAvg Round ${state.flModel.round} complete across ${agg.participantCount} node(s), ${agg.totalSamples} total samples${rejectedMsg}.`);
}

export function receiveGlobalModel(payload) {
    if (!payload || payload.datasetKey !== state.flDatasetKey) return;
    if (payload.senderRole && payload.senderRole !== 'professor') return;
    if (!payload.params || typeof payload.params !== 'object') return;

    state.flModel.round = Number(payload.round) || state.flModel.round + 1;
    state.flModel.params = { ...payload.params };
    state.flModel.loss = evaluateLoss(state.flDatasetKey, state.flLocalSamples, state.flModel.params);
    state.flClientUpdates = {};

    updateFlUI();
    setStepState(4);
    renderFlLog(`Synced Global Model from "${payload.sender || 'Host'}" for Round ${state.flModel.round} (Local eval loss: ${state.flModel.loss}).`);
}

export function resetFederatedLab() {
    initFlDataset(state.flDatasetKey);
    renderFlLog('Federated Lab model reset to Round 0.');
}

export function initFederatedLab() {
    document.querySelectorAll('.fl-dataset-card[data-fl-dataset]').forEach((card) => {
        card.addEventListener('click', () => {
            initFlDataset(card.dataset.flDataset);
        });
    });

    const epochsInput = document.getElementById('fl-param-epochs');
    const epochsVal = document.getElementById('fl-val-epochs');
    if (epochsInput && epochsVal) {
        epochsInput.addEventListener('input', () => {
            epochsVal.textContent = epochsInput.value;
        });
    }

    const lrInput = document.getElementById('fl-param-lr');
    const lrVal = document.getElementById('fl-val-lr');
    if (lrInput && lrVal) {
        lrInput.addEventListener('input', () => {
            lrVal.textContent = lrInput.value;
        });
    }

    const dpInput = document.getElementById('fl-param-dp');
    const dpVal = document.getElementById('fl-val-dp');
    if (dpInput && dpVal) {
        dpInput.addEventListener('change', () => {
            dpVal.textContent = dpInput.checked ? 'On' : 'Off';
        });
    }

    document.getElementById('flTrainBtn')?.addEventListener('click', trainLocalModel);
    document.getElementById('flAggregateBtn')?.addEventListener('click', aggregateFederatedRound);
    document.getElementById('flResetBtn')?.addEventListener('click', resetFederatedLab);

    initFlDataset('salary');
}
