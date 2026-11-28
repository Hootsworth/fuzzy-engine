const DEFAULT_HOST_CODE = `// Host / Professor Reference Code Workspace
// Changes here mirror live on all connected student screens!
function calculateFedAvg(updates) {
  const total = updates.reduce((sum, u) => sum + u.samples, 0);
  if (total <= 0) return { w: 0, b: 0 };
  return updates.reduce((global, u) => {
    const share = u.samples / total;
    global.w += u.w * share;
    global.b += u.b * share;
    return global;
  }, { w: 0, b: 0 });
}
`;

const DEFAULT_STUDENT_CODE = `// Student Workspace
// Write your experiment or algorithm code here...
console.log("Connected to Pixels Mesh Node!");
`;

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

    codeDocs: {},
    activeCodeOwner: '',
    hostCodeBuffer: DEFAULT_HOST_CODE,
    studentCodeBuffer: DEFAULT_STUDENT_CODE,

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
    state.codeDocs = {};
    state.activeCodeOwner = '';
    state.hostCodeBuffer = DEFAULT_HOST_CODE;
    state.studentCodeBuffer = DEFAULT_STUDENT_CODE;
    state.flClientUpdates = {};
    state.strokes = [];
    for (const entry of state.remoteCursors.values()) {
        entry.el?.remove();
    }
    state.remoteCursors.clear();
}
