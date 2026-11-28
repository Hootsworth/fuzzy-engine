function statsForGroup(rows) {
    const count = rows.length;
    if (count === 0) {
        return { count: 0, accuracy: 0, positiveRate: 0, tpr: 0, fpr: 0 };
    }

    let correct = 0;
    let predPos = 0;
    let tp = 0;
    let pos = 0;
    let fp = 0;
    let neg = 0;

    for (const r of rows) {
        if (r.pred === r.y) correct += 1;
        if (r.pred === 1) predPos += 1;
        if (r.y === 1) {
            pos += 1;
            if (r.pred === 1) tp += 1;
        } else {
            neg += 1;
            if (r.pred === 1) fp += 1;
        }
    }

    return {
        count,
        accuracy: Number((correct / count).toFixed(4)),
        positiveRate: Number((predPos / count).toFixed(4)),
        tpr: pos > 0 ? Number((tp / pos).toFixed(4)) : 0,
        fpr: neg > 0 ? Number((fp / neg).toFixed(4)) : 0
    };
}

export function computeGroupFairness(predictions) {
    const g0Rows = [];
    const g1Rows = [];
    for (const p of predictions || []) {
        if (p.group === 0) g0Rows.push(p);
        else if (p.group === 1) g1Rows.push(p);
    }

    const group0 = statsForGroup(g0Rows);
    const group1 = statsForGroup(g1Rows);

    const demographicParityDiff = Number(Math.abs(group0.positiveRate - group1.positiveRate).toFixed(4));
    const equalizedOddsDiff = Number(
        Math.max(
            Math.abs(group0.tpr - group1.tpr),
            Math.abs(group0.fpr - group1.fpr)
        ).toFixed(4)
    );

    return {
        group0,
        group1,
        demographicParityDiff,
        equalizedOddsDiff
    };
}

export function computeClientFairness(clientAccuracies) {
    const entries = Object.entries(clientAccuracies || {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v));
    if (entries.length === 0) {
        return { meanAcc: null, minAcc: null, maxAcc: null, stdAcc: null, worstClient: null };
    }

    let sum = 0;
    let minAcc = Infinity;
    let maxAcc = -Infinity;
    let worstClient = entries[0][0];

    for (const [name, acc] of entries) {
        sum += acc;
        if (acc < minAcc) {
            minAcc = acc;
            worstClient = name;
        }
        if (acc > maxAcc) maxAcc = acc;
    }

    const meanAcc = sum / entries.length;
    const variance = entries.reduce((acc, [, v]) => acc + (v - meanAcc) ** 2, 0) / entries.length;

    return {
        meanAcc: Number(meanAcc.toFixed(4)),
        minAcc: Number(minAcc.toFixed(4)),
        maxAcc: Number(maxAcc.toFixed(4)),
        stdAcc: Number(Math.sqrt(variance).toFixed(4)),
        worstClient
    };
}
