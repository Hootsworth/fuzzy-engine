export function runMembershipInferenceAudit({
    evaluateOneLoss,
    memberSamples,
    nonMemberSamples
}) {
    if (!Array.isArray(memberSamples) || !Array.isArray(nonMemberSamples) || memberSamples.length === 0 || nonMemberSamples.length === 0) {
        throw new Error('Both member and non-member sample sets are required for MIA audit.');
    }

    const memberLosses = memberSamples.map((s) => evaluateOneLoss(s)).filter(Number.isFinite);
    const nonMemberLosses = nonMemberSamples.map((s) => evaluateOneLoss(s)).filter(Number.isFinite);

    if (memberLosses.length === 0 || nonMemberLosses.length === 0) {
        throw new Error('Could not compute valid sample losses for MIA.');
    }

    const memberAvgLoss = memberLosses.reduce((a, b) => a + b, 0) / memberLosses.length;
    const nonMemberAvgLoss = nonMemberLosses.reduce((a, b) => a + b, 0) / nonMemberLosses.length;

    // Exact Mann-Whitney U / empirical ROC AUC: P(memberLoss < nonMemberLoss) + 0.5 * P(equal)
    let wins = 0;
    for (const ml of memberLosses) {
        for (const nl of nonMemberLosses) {
            if (ml < nl) wins += 1;
            else if (ml === nl) wins += 0.5;
        }
    }
    const aucRoc = wins / (memberLosses.length * nonMemberLosses.length);

    // Yeom-style threshold attack: classify as member if loss <= mean(memberLosses)
    const threshold = memberAvgLoss;
    let correct = 0;
    for (const ml of memberLosses) {
        if (ml <= threshold) correct += 1;
    }
    for (const nl of nonMemberLosses) {
        if (nl > threshold) correct += 1;
    }

    const miaAccuracy = correct / (memberLosses.length + nonMemberLosses.length);
    const miaAdvantage = Math.max(0, 2 * miaAccuracy - 1);

    let riskLevel = 'Low';
    if (aucRoc >= 0.65) riskLevel = 'High';
    else if (aucRoc >= 0.55) riskLevel = 'Moderate';

    return {
        aucRoc: Number(aucRoc.toFixed(4)),
        miaAccuracy: Number(miaAccuracy.toFixed(4)),
        miaAdvantage: Number(miaAdvantage.toFixed(4)),
        memberAvgLoss: Number(memberAvgLoss.toFixed(4)),
        nonMemberAvgLoss: Number(nonMemberAvgLoss.toFixed(4)),
        riskLevel
    };
}
