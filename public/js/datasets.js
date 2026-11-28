import { createRng } from './prng.js';
import { createMlpSpec, initMlpWeights } from './mlp.js';

export const DATASET_CATALOG = {
    salary: {
        key: 'salary',
        name: 'Salary Predictor (Linear Regression)',
        shortTitle: '📈 Salary',
        desc: 'Linear Reg (y=wx+b)',
        kind: 'linear',
        task: 'regression',
        defaultLr: 0.01,
        lrMin: 0.002,
        lrMax: 0.025,
        lrStep: 0.001,
        lossLabel: 'Local Loss (MSE)',
        hasFairness: false
    },
    churn: {
        key: 'churn',
        name: 'Customer Churn (2D Logistic)',
        shortTitle: '⚡ Churn',
        desc: '2D Logistic (BCE)',
        kind: 'logistic2d',
        task: 'binary',
        defaultLr: 0.15,
        lrMin: 0.02,
        lrMax: 0.4,
        lrStep: 0.02,
        lossLabel: 'Local Loss (BCE)',
        hasFairness: false
    },
    credit_fairness: {
        key: 'credit_fairness',
        name: 'Credit Approval Fairness (MLP 8→16→1)',
        shortTitle: '⚖️ Credit',
        desc: 'Fairness MLP (DPD/EOD)',
        kind: 'mlp',
        task: 'binary',
        defaultLr: 0.08,
        lrMin: 0.01,
        lrMax: 0.25,
        lrStep: 0.01,
        lossLabel: 'Cross-Entropy Loss',
        hasFairness: true
    },
    digits_mlp: {
        key: 'digits_mlp',
        name: '8x8 Digit Recognizer (MLP 64→20→10)',
        shortTitle: '🔢 Digits',
        desc: '64px Multi-Class NN',
        kind: 'mlp',
        task: 'multiclass',
        defaultLr: 0.12,
        lrMin: 0.02,
        lrMax: 0.3,
        lrStep: 0.02,
        lossLabel: 'Cross-Entropy Loss',
        hasFairness: false
    }
};

// Canonical 8x8 bitmaps for digits 0..9
const DIGIT_TEMPLATES = [
    [
        '00111100',
        '01100110',
        '01100110',
        '01100110',
        '01100110',
        '01100110',
        '01100110',
        '00111100'
    ],
    [
        '00011000',
        '00111000',
        '01011000',
        '00011000',
        '00011000',
        '00011000',
        '00011000',
        '01111110'
    ],
    [
        '00111100',
        '01100110',
        '00000110',
        '00001100',
        '00011000',
        '00110000',
        '01100000',
        '01111110'
    ],
    [
        '00111100',
        '01100110',
        '00000110',
        '00111100',
        '00000110',
        '00000110',
        '01100110',
        '00111100'
    ],
    [
        '00001100',
        '00011100',
        '00101100',
        '01001100',
        '01111110',
        '00001100',
        '00001100',
        '00001100'
    ],
    [
        '01111110',
        '01100000',
        '01100000',
        '01111100',
        '00000110',
        '00000110',
        '01100110',
        '00111100'
    ],
    [
        '00111100',
        '01100000',
        '01100000',
        '01111100',
        '01100110',
        '01100110',
        '01100110',
        '00111100'
    ],
    [
        '01111110',
        '00000110',
        '00001100',
        '00011000',
        '00110000',
        '00110000',
        '00110000',
        '00110000'
    ],
    [
        '00111100',
        '01100110',
        '01100110',
        '00111100',
        '01100110',
        '01100110',
        '01100110',
        '00111100'
    ],
    [
        '00111100',
        '01100110',
        '01100110',
        '01100110',
        '00111110',
        '00000110',
        '00000110',
        '00111100'
    ]
];

function sampleDigitPattern(digit, rng) {
    const grid = DIGIT_TEMPLATES[digit];
    const dx = Math.floor(rng.next() * 3) - 1;
    const dy = Math.floor(rng.next() * 3) - 1;
    const x = new Array(64);
    for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
            const sr = r - dy;
            const sc = c - dx;
            const base = (sr >= 0 && sr < 8 && sc >= 0 && sc < 8 && grid[sr][sc] === '1') ? 0.9 : 0.05;
            const jitter = (rng.next() - 0.5) * 0.14;
            x[r * 8 + c] = Math.min(1, Math.max(0, Number((base + jitter).toFixed(3))));
        }
    }
    return { x, y: digit };
}

function sampleCreditApplicant(rng, groupBias = 0.5, labelTarget = null) {
    const group = rng.next() < groupBias ? 1 : 0;
    const income = Math.min(1, Math.max(0, rng.gaussian(group === 0 ? 0.58 : 0.48, 0.2)));
    const utilization = Math.min(1, Math.max(0, rng.gaussian(group === 0 ? 0.35 : 0.46, 0.2)));
    const tenure = rng.next();
    const paymentHistory = Math.min(1, Math.max(0, rng.gaussian(0.62, 0.22)));
    const savings = Math.min(1, Math.max(0, rng.gaussian(0.5, 0.25)));
    const debtRatio = Math.min(1, Math.max(0, rng.gaussian(0.4, 0.22)));
    const inquiries = rng.next();
    const regionalIndex = group === 0 ? 0.2 + rng.next() * 0.3 : 0.5 + rng.next() * 0.4;

    const score =
        2.3 * income +
        1.7 * paymentHistory +
        1.1 * savings +
        0.7 * tenure -
        1.8 * debtRatio -
        1.4 * utilization -
        0.9 * inquiries -
        0.25 * regionalIndex -
        0.55;

    const y = score + rng.gaussian(0, 0.18) > 0 ? 1 : 0;
    if (labelTarget !== null && y !== labelTarget) {
        return null;
    }

    return {
        x: [income, utilization, tenure, paymentHistory, savings, debtRatio, inquiries, regionalIndex],
        y,
        group
    };
}

export function buildDatasetPartition({
    datasetKey,
    count = 160,
    evalCount = 100,
    skewProfile = 'iid',
    seed = 42
}) {
    const rng = createRng(seed);

    if (datasetKey === 'salary') {
        const gen = (n) => {
            const out = [];
            for (let i = 0; i < n; i++) {
                const x = rng.next() * 10;
                const y = 2.5 * x + 10 + (rng.next() - 0.5) * 2;
                out.push({ x, y });
            }
            return out;
        };
        return {
            datasetKey,
            spec: null,
            initialWeights: [0.1, 0.1],
            train: gen(count),
            evalSet: gen(evalCount)
        };
    }

    if (datasetKey === 'churn') {
        const gen = (n) => {
            const out = [];
            for (let i = 0; i < n; i++) {
                const x1 = rng.next();
                const x2 = rng.next();
                const label = x1 + x2 + (rng.next() - 0.5) * 0.12 > 1.0 ? 1 : 0;
                out.push({ x1, x2, label });
            }
            return out;
        };
        return {
            datasetKey,
            spec: null,
            initialWeights: [0.1, 0.1, -0.1],
            train: gen(count),
            evalSet: gen(evalCount)
        };
    }

    if (datasetKey === 'credit_fairness') {
        const spec = createMlpSpec({ inputDim: 8, hiddenDim: 16, outputDim: 1, task: 'binary' });
        const initialWeights = initMlpWeights(spec, 1337);
        const groupBias = skewProfile === 'majority_heavy'
            ? 0.15
            : (skewProfile === 'minority_heavy' ? 0.85 : 0.5);

        const train = [];
        let guard = 0;
        while (train.length < count && guard < count * 10) {
            guard += 1;
            const targetLabel = skewProfile === 'label_skew' ? (rng.next() < 0.78 ? 1 : 0) : null;
            const sample = sampleCreditApplicant(rng, groupBias, targetLabel);
            if (sample) train.push(sample);
        }

        // Balanced evaluation set across groups (50/50)
        const evalSet = [];
        for (let i = 0; i < evalCount; i++) {
            const sample = sampleCreditApplicant(rng, 0.5, null);
            if (sample) evalSet.push(sample);
        }

        return {
            datasetKey,
            spec,
            initialWeights,
            train,
            evalSet
        };
    }

    if (datasetKey === 'digits_mlp') {
        const spec = createMlpSpec({ inputDim: 64, hiddenDim: 20, outputDim: 10, task: 'multiclass' });
        const initialWeights = initMlpWeights(spec, 2026);
        const train = [];
        for (let i = 0; i < count; i++) {
            let digit = Math.floor(rng.next() * 10);
            if (skewProfile === 'majority_heavy' && rng.next() < 0.8) {
                digit = Math.floor(rng.next() * 5); // biased to 0..4
            } else if (skewProfile === 'minority_heavy' && rng.next() < 0.8) {
                digit = 5 + Math.floor(rng.next() * 5); // biased to 5..9
            }
            train.push(sampleDigitPattern(digit, rng));
        }

        const evalSet = [];
        for (let i = 0; i < evalCount; i++) {
            evalSet.push(sampleDigitPattern(i % 10, rng));
        }

        return {
            datasetKey,
            spec,
            initialWeights,
            train,
            evalSet
        };
    }

    throw new Error(`Unknown datasetKey: ${datasetKey}`);
}
