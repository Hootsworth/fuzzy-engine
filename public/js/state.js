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

export const FEED_CHANNELS = ['#all', '#general', '#announcements', '#fl-experiments', '#code-lab', '#study-group'];

export function createDefaultAiSessions() {
    return [{
        id: 'ai-session-1',
        title: 'Course & Research Assistant',
        messages: []
    }];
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
    aiSessions: createDefaultAiSessions(),
    activeAiSessionId: 'ai-session-1',
    aiIncludeWorkspaceContext: true,
    hasCourseDocs: false,
    courseDocs: [],

    activeFeedChannel: '#all',
    feedScope: 'broadcast',
    feedAttachment: null,
    feedPosts: [],
    feedUnreadCounts: new Map(FEED_CHANNELS.map((c) => [c, 0])),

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

    currentColor: '#f2f2f2',
    strokes: [],
    remoteCursors: new Map(),

    cursorMode: localStorage.getItem('pixels_cursor_mode') || 'basic',
    codeFontSize: Number.parseInt(localStorage.getItem('pixels_code_font_size') || '14', 10) || 14,
    codeTabSize: Number.parseInt(localStorage.getItem('pixels_code_tab_size') || '2', 10) || 2,
    uiDensity: localStorage.getItem('pixels_ui_density') === 'compact' ? 'compact' : 'comfortable',
    aiApiKey: localStorage.getItem('pixels_ai_api_key') || '',
    aiDetected: {
        provider: null,
        modelLabel: 'Auto-Detect (Local Backup)',
        modelId: null,
        detectionMethod: 'offline-fallback'
    },

    classroomPolicy: {
        blackboardLocked: false,
        sharedAi: {
            enabled: false,
            hasKey: false,
            perStudentPerMin: 5,
            perStudentSessionCap: 25,
            classroomSessionCap: 150,
            maxOutputTokens: 2048,
            classroomUsed: 0,
            classroomRemaining: 150,
            activeStudents: 0,
            studentUsed: 0,
            studentRemaining: 25
        }
    },

    codeAnnotations: {},
    codeAnnotateMode: false,
    codeInkColor: '#00d992',
    studentInkHidden: false,

    lastExperimentReport: null,
    auditLedger: {
        entries: [],
        verification: null
    }
};

export function resetSessionState() {
    state.aiSessions = createDefaultAiSessions();
    state.activeAiSessionId = 'ai-session-1';
    state.hasCourseDocs = false;
    state.courseDocs = [];
    state.activeFeedChannel = '#all';
    state.feedAttachment = null;
    state.feedPosts = [];
    state.feedUnreadCounts = new Map(FEED_CHANNELS.map((c) => [c, 0]));
    state.codeLanguage = 'python';
    state.codeDocs = {};
    state.activeCodeOwner = '';
    state.hostCodeBuffers = { ...DEFAULT_HOST_CODES };
    state.studentCodeBuffers = { ...DEFAULT_STUDENT_CODES };
    state.hostCodeBuffer = DEFAULT_HOST_CODES.python;
    state.studentCodeBuffer = DEFAULT_STUDENT_CODES.python;
    state.codeAnnotations = {};
    state.codeAnnotateMode = false;
    state.studentInkHidden = false;
    state.classroomPolicy = {
        blackboardLocked: false,
        sharedAi: {
            enabled: false,
            hasKey: false,
            perStudentPerMin: 5,
            perStudentSessionCap: 25,
            classroomSessionCap: 150,
            maxOutputTokens: 2048,
            classroomUsed: 0,
            classroomRemaining: 150,
            activeStudents: 0,
            studentUsed: 0,
            studentRemaining: 25
        }
    };
    state.flClientUpdates = {};
    state.strokes = [];
    for (const entry of state.remoteCursors.values()) {
        entry.el?.remove();
    }
    state.remoteCursors.clear();
}
