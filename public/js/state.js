const DEFAULT_HOST_CODES = {
    python: `# Host / Professor Reference (Python 3)
# Changes here mirror live on all connected student screens!
import sys

def fedavg(updates):
    total = sum(u["samples"] for u in updates)
    if total <= 0:
        return 0.0, 0.0
    w = sum(u["w"] * (u["samples"] / total) for u in updates)
    b = sum(u["b"] * (u["samples"] / total) for u in updates)
    return w, b

sample_updates = [
    {"samples": 120, "w": 2.45, "b": 9.8},
    {"samples": 80, "w": 2.60, "b": 10.2},
]
w, b = fedavg(sample_updates)
print(f"FedAvg Global -> w={w:.4f}, b={b:.4f}")
`,
    cpp: `// Host / Professor Reference (C++17)
// Changes here mirror live on all connected student screens!
#include <iomanip>
#include <iostream>
#include <vector>

struct ClientUpdate {
    int samples;
    double w;
    double b;
};

int main() {
    std::vector<ClientUpdate> updates = {
        {120, 2.45, 9.80},
        {80, 2.60, 10.20}
    };

    double total = 0.0;
    for (const auto& u : updates) total += u.samples;

    double w = 0.0, b = 0.0;
    for (const auto& u : updates) {
        double share = u.samples / total;
        w += u.w * share;
        b += u.b * share;
    }

    std::cout << std::fixed << std::setprecision(4)
              << "FedAvg Global -> w=" << w << ", b=" << b << "\\n";
    return 0;
}
`
};

const DEFAULT_STUDENT_CODES = {
    python: `# Student Sandbox (Python 3)
# Press Run Code (or Ctrl/Cmd + Enter) to execute locally!
name = input().strip() if False else "Pixels Node"
squares = [x * x for x in range(1, 6)]
print(f"{name} ready | squares={squares}")
`,
    cpp: `// Student Sandbox (C++17)
// Press Run Code (or Ctrl/Cmd + Enter) to compile & execute locally!
#include <iostream>
#include <vector>

int main() {
    std::vector<int> vals = {1, 2, 3, 4, 5};
    int sum = 0;
    for (int v : vals) sum += v * v;
    std::cout << "Pixels C++17 Node ready | sum_sq=" << sum << "\\n";
    return 0;
}
`
};

export const CHANNELS = ['#general', '#fl-experiments', '#code-lab', '#audit-log'];

export function createChatChannels() {
    const map = new Map();
    for (const ch of CHANNELS) {
        map.set(ch, []);
    }
    return map;
}

export const state = {
    username: '',
    role: 'student',
    sessionToken: '',
    localSocket: null,
    discoveredLans: [],
    nodeStatus: {
        status: 'offline',
        lanName: '',
        peerCount: 0,
        localIp: '',
        localPort: 0,
        peers: [],
        fingerprint: '',
        rejectedTamperedCount: 0
    },

    activeView: 'chat',
    activeChannel: '#general',
    chatChannels: createChatChannels(),
    unreadCounts: new Map(CHANNELS.map((c) => [c, 0])),

    feedScope: 'broadcast',
    feedAttachment: null,

    codeLanguage: 'python',
    codeDocs: {},
    activeCodeOwner: '',
    hostCodeBuffers: { ...DEFAULT_HOST_CODES },
    studentCodeBuffers: { ...DEFAULT_STUDENT_CODES },
    hostCodeBuffer: DEFAULT_HOST_CODES.python,
    studentCodeBuffer: DEFAULT_STUDENT_CODES.python,

    flDatasetKey: 'credit_fairness',
    flAggregator: 'fedavg',
    flAttackMode: 'honest',
    flSkewProfile: 'iid',
    flSpec: null,
    flLocalSamples: [],
    flEvalSamples: [],
    flClientUpdates: {},
    flModel: {
        weights: [],
        round: 0,
        loss: null,
        accuracy: null,
        lossHistory: [],
        accuracyHistory: [],
        fairness: null,
        privacy: { epsilon: 0, delta: 1e-5, status: 'Idle', rounds: 0 },
        mia: null,
        lastDiagnostics: [],
        rejectedUsers: []
    },

    currentColor: '#1a1a1a',
    strokes: [],
    remoteCursors: new Map(),

    cursorMode: localStorage.getItem('pixels_cursor_mode') || 'basic',
    slmMode: localStorage.getItem('pixels_slm_mode') || 'ollama',
    ollamaHost: localStorage.getItem('pixels_ollama_host') || 'http://localhost:11434',
    ollamaModel: localStorage.getItem('pixels_ollama_model') || 'qwen2.5-coder:latest',

    lastExperimentReport: null,
    auditLedger: {
        entries: [],
        verification: null
    }
};

export function resetSessionState() {
    state.activeChannel = '#general';
    state.chatChannels = createChatChannels();
    state.unreadCounts = new Map(CHANNELS.map((c) => [c, 0]));
    state.feedAttachment = null;
    state.codeLanguage = 'python';
    state.codeDocs = {};
    state.activeCodeOwner = '';
    state.hostCodeBuffers = { ...DEFAULT_HOST_CODES };
    state.studentCodeBuffers = { ...DEFAULT_STUDENT_CODES };
    state.hostCodeBuffer = DEFAULT_HOST_CODES.python;
    state.studentCodeBuffer = DEFAULT_STUDENT_CODES.python;
    state.flClientUpdates = {};
    state.strokes = [];
    for (const entry of state.remoteCursors.values()) {
        entry.el?.remove();
    }
    state.remoteCursors.clear();
}
