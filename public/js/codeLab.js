import { state } from './state.js';
import { el, clear, sanitizeColor } from './dom.js';
import { createIcon } from './icons.js';
import { sendMeshEvent } from './network.js';

let debounceTimer = null;
let isRunning = false;
let inkResizeObserver = null;
const INK_COLORS = [
    { color: '#00d992', label: 'Green ink' },
    { color: '#fbbf24', label: 'Amber ink' },
    { color: '#f472b6', label: 'Rose ink' },
    { color: '#38bdf8', label: 'Cyan ink' }
];

function getAnnotationsFor(studentName) {
    if (!studentName) return [];
    if (!Array.isArray(state.codeAnnotations[studentName])) {
        state.codeAnnotations[studentName] = [];
    }
    return state.codeAnnotations[studentName];
}

function redrawInkCanvas(canvas, studentName, hiddenOverride = false) {
    if (!canvas) return;
    const parent = canvas.parentElement;
    if (parent) {
        const w = parent.clientWidth || 1;
        const h = parent.clientHeight || 1;
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (hiddenOverride || !studentName) return;
    const strokes = state.codeAnnotations[studentName];
    if (!Array.isArray(strokes) || strokes.length === 0) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const s of strokes) {
        if (
            typeof s?.x0 !== 'number' ||
            typeof s?.y0 !== 'number' ||
            typeof s?.x1 !== 'number' ||
            typeof s?.y1 !== 'number'
        ) {
            continue;
        }
        ctx.beginPath();
        ctx.moveTo(s.x0 * w, s.y0 * h);
        ctx.lineTo(s.x1 * w, s.y1 * h);
        ctx.strokeStyle = sanitizeColor(s.color, '#00d992');
        ctx.stroke();
    }
}

export function refreshActiveCodeInk() {
    if (state.role === 'professor') {
        const profCanvas = document.getElementById('profInspectorInkCanvas');
        redrawInkCanvas(profCanvas, state.activeCodeOwner, false);
        updateProfInkToolbarState();
    } else {
        const studentCanvas = document.getElementById('studentCodeInkCanvas');
        redrawInkCanvas(studentCanvas, state.username, state.studentInkHidden);
        updateStudentInkControls();
    }
}

function updateProfInkToolbarState() {
    const toolbar = document.getElementById('prof-code-ink-toolbar');
    const toggleBtn = document.getElementById('profToggleAnnotateBtn');
    const undoBtn = document.getElementById('profUndoInkBtn');
    const clearBtn = document.getElementById('profClearInkBtn');
    const canvas = document.getElementById('profInspectorInkCanvas');

    const hasStudent = Boolean(state.activeCodeOwner);
    const hasStrokes = hasStudent && getAnnotationsFor(state.activeCodeOwner).length > 0;

    if (toolbar) toolbar.classList.toggle('is-disabled', !hasStudent);
    if (toggleBtn) {
        toggleBtn.disabled = !hasStudent;
        toggleBtn.classList.toggle('active', hasStudent && state.codeAnnotateMode);
        toggleBtn.textContent = state.codeAnnotateMode ? 'Drawing Ink' : 'Draw on Code';
    }
    if (undoBtn) undoBtn.disabled = !hasStrokes;
    if (clearBtn) clearBtn.disabled = !hasStrokes;
    if (canvas) {
        canvas.classList.toggle('drawing-active', hasStudent && state.codeAnnotateMode);
    }
}

function updateStudentInkControls() {
    const wrap = document.getElementById('student-ink-controls');
    const toggleBtn = document.getElementById('studentToggleInkBtn');
    const count = getAnnotationsFor(state.username).length;

    if (wrap) wrap.hidden = count === 0;
    if (toggleBtn) toggleBtn.textContent = state.studentInkHidden ? 'Show' : 'Hide';
}

export function applyCodeEditorPreferences() {
    const root = document.documentElement;
    root.style.setProperty('--code-font-size', `${state.codeFontSize || 14}px`);
    root.style.setProperty('--code-tab-size', String(state.codeTabSize || 2));
}

function flushCodeBroadcast(roleType, code) {
    sendMeshEvent('code_update', {
        author: state.username,
        role: roleType,
        language: state.codeLanguage,
        code
    });
}

function scheduleCodeBroadcast(roleType, code) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
        flushCodeBroadcast(roleType, code);
        debounceTimer = null;
    }, 150);
}

function updateRunButtonLabels() {
    const langName = state.codeLanguage === 'cpp' ? 'C++17' : 'Python 3';
    const runBtn = document.getElementById('runCodeBtn');
    if (runBtn) {
        clear(runBtn);
        runBtn.appendChild(createIcon('play', 14));
        runBtn.appendChild(document.createTextNode(isRunning ? 'Running...' : `Run ${langName}`));
        runBtn.disabled = isRunning;
    }

    const inspectBtn = document.getElementById('runInspectedBtn');
    if (inspectBtn) {
        const showInspect = state.role === 'professor' && Boolean(state.activeCodeOwner);
        inspectBtn.hidden = !showInspect;
        inspectBtn.disabled = isRunning;
    }
}

function setConsoleOutput({ statusText, statusTone = 'neutral', metaText = '', outputText = '' }) {
    const statusEl = document.getElementById('code-run-status');
    const metaEl = document.getElementById('code-run-meta');
    const outEl = document.getElementById('code-console-output');

    if (statusEl) {
        statusEl.textContent = statusText;
        statusEl.dataset.tone = statusTone;
    }
    if (metaEl) metaEl.textContent = metaText;
    if (outEl) outEl.textContent = outputText;
}

export async function executeCodeInSandbox(sourceCode, sourceLabel = 'Local') {
    if (isRunning) return;
    if (!sourceCode || !sourceCode.trim()) {
        setConsoleOutput({
            statusText: 'Empty Buffer',
            statusTone: 'error',
            metaText: sourceLabel,
            outputText: 'Write some code before running.'
        });
        return;
    }

    isRunning = true;
    updateRunButtonLabels();

    const langLabel = state.codeLanguage === 'cpp' ? 'C++17' : 'Python 3';
    setConsoleOutput({
        statusText: state.codeLanguage === 'cpp' ? 'Compiling...' : 'Running...',
        statusTone: 'neutral',
        metaText: `${sourceLabel} · ${langLabel}`,
        outputText: 'Executing in isolated temp directory...'
    });

    const stdinVal = document.getElementById('codeStdinInput')?.value || '';

    try {
        const res = await fetch('/api/code/run', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': state.sessionToken
            },
            body: JSON.stringify({
                language: state.codeLanguage,
                code: sourceCode,
                stdin: stdinVal
            })
        });

        const data = await res.json();
        if (!res.ok) {
            setConsoleOutput({
                statusText: 'Request Error',
                statusTone: 'error',
                metaText: `${sourceLabel} · HTTP ${res.status}`,
                outputText: data.error || res.statusText
            });
            return;
        }

        const sections = [];
        if (data.stdout) sections.push(data.stdout);
        if (data.stderr) {
            sections.push(data.stdout ? `\n--- stderr ---\n${data.stderr}` : data.stderr);
        }
        if (sections.length === 0) {
            sections.push('(Program completed with no output)');
        }

        let statusText = 'Exited 0';
        let statusTone = 'ok';
        if (data.timedOut) {
            statusText = 'Timed Out';
            statusTone = 'error';
        } else if (!data.ok) {
            statusText = data.phase === 'compile' ? 'Compile Error' : `Exited ${data.exitCode}`;
            statusTone = 'error';
        }

        const timing = `compile ${data.compileTimeMs}ms | run ${data.runTimeMs}ms | ${data.compiler}`;
        setConsoleOutput({
            statusText,
            statusTone,
            metaText: `${sourceLabel} · ${timing}`,
            outputText: sections.join('')
        });
    } catch (err) {
        setConsoleOutput({
            statusText: 'Connection Error',
            statusTone: 'error',
            metaText: sourceLabel,
            outputText: err.message
        });
    } finally {
        isRunning = false;
        updateRunButtonLabels();
    }
}

export function renderParticipantList() {
    const list = document.getElementById('editor-list');
    if (!list) return;
    clear(list);

    const isHost = state.role === 'professor';
    list.appendChild(
        el('div', { className: `editor-tab ${isHost ? 'active' : ''}` }, [
            el('span', { className: 'inline-icon-row' }, [
                createIcon('award', 15),
                'Professor (Host)'
            ]),
            el('small', { textContent: 'Broadcasting Live Shadow' })
        ])
    );

    const students = Object.keys(state.codeDocs);
    for (const name of students) {
        if (isHost) {
            const btn = el('button', {
                type: 'button',
                className: `editor-tab ${state.activeCodeOwner === name ? 'active' : ''} hover-target`,
                onClick: () => inspectStudent(name)
            }, [
                el('span', { className: 'inline-icon-row' }, [
                    createIcon('user', 15),
                    name
                ]),
                el('small', { textContent: 'Click to inspect & run' })
            ]);
            list.appendChild(btn);
        } else {
            list.appendChild(
                el('div', { className: 'editor-tab' }, [
                    el('span', { className: 'inline-icon-row' }, [
                        createIcon('user', 15),
                        name
                    ]),
                    el('small', { textContent: 'Connected peer' })
                ])
            );
        }
    }
}

export function inspectStudent(studentName) {
    if (state.role !== 'professor') return;
    state.activeCodeOwner = studentName;
    renderParticipantList();
    updateRunButtonLabels();

    const title = document.getElementById('inspector-title');
    if (title) title.textContent = `Student Inspector: ${studentName}`;

    const inspector = document.getElementById('studentInspectorEditor');
    if (inspector) {
        inspector.value = state.codeDocs[studentName] || '// No code written yet.';
    }
    refreshActiveCodeInk();
}

function attachRunShortcut(textarea, getCodeFn, label) {
    textarea.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            executeCodeInSandbox(getCodeFn(), label);
        }
    });
}

function wireInkDrawingCanvas(canvas) {
    let drawing = false;
    let lastX = 0;
    let lastY = 0;
    let currentStrokeId = '';

    const toNorm = (e) => {
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(rect.width, 1);
        const h = Math.max(rect.height, 1);
        return {
            x: Math.max(0, Math.min(1, (e.clientX - rect.left) / w)),
            y: Math.max(0, Math.min(1, (e.clientY - rect.top) / h))
        };
    };

    canvas.addEventListener('pointerdown', (e) => {
        if (state.role !== 'professor' || !state.codeAnnotateMode || !state.activeCodeOwner) return;
        drawing = true;
        currentStrokeId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const pt = toNorm(e);
        lastX = pt.x;
        lastY = pt.y;
    });

    canvas.addEventListener('pointermove', (e) => {
        if (!drawing || !state.codeAnnotateMode || !state.activeCodeOwner) return;
        const pt = toNorm(e);
        const stroke = {
            strokeId: currentStrokeId,
            x0: lastX,
            y0: lastY,
            x1: pt.x,
            y1: pt.y,
            color: state.codeInkColor || '#00d992'
        };
        const target = state.activeCodeOwner;
        getAnnotationsFor(target).push(stroke);
        redrawInkCanvas(canvas, target, false);
        updateProfInkToolbarState();
        sendMeshEvent('code_annotate', {
            targetStudent: target,
            action: 'stroke',
            stroke
        });
        lastX = pt.x;
        lastY = pt.y;
    });

    const stop = () => {
        drawing = false;
    };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('pointerleave', stop);
}

export function renderCodeLab() {
    applyCodeEditorPreferences();

    const isHost = state.role === 'professor';
    const layoutEl = document.getElementById('code-lab-layout');
    const sidebarEl = document.getElementById('code-sidebar');
    if (sidebarEl) sidebarEl.hidden = !isHost;
    if (layoutEl) layoutEl.classList.toggle('student-fullwidth', !isHost);

    const roleChip = document.getElementById('code-role-chip');
    if (roleChip) roleChip.textContent = isHost ? 'Professor / Host' : 'Student';

    const langSelect = document.getElementById('code-language-select');
    if (langSelect) langSelect.value = state.codeLanguage;

    const workspace = document.getElementById('code-workspace-container');
    if (!workspace) return;
    clear(workspace);
    workspace.className = 'dual-editor-grid';

    if (inkResizeObserver) {
        inkResizeObserver.disconnect();
        inkResizeObserver = null;
    }

    const langTag = state.codeLanguage === 'cpp' ? 'C++17' : 'Python 3';

    if (isHost) {
        const hostVal = state.hostCodeBuffers[state.codeLanguage] ?? state.hostCodeBuffer;
        state.hostCodeBuffer = hostVal;

        const hostTextarea = el('textarea', {
            id: 'hostCodeEditor',
            className: 'code-textarea text-input',
            spellcheck: 'false'
        });
        hostTextarea.value = hostVal;
        hostTextarea.addEventListener('input', () => {
            state.hostCodeBuffers[state.codeLanguage] = hostTextarea.value;
            state.hostCodeBuffer = hostTextarea.value;
            scheduleCodeBroadcast('professor', hostTextarea.value);
        });
        hostTextarea.addEventListener('blur', () => {
            if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
            flushCodeBroadcast('professor', hostTextarea.value);
        });
        attachRunShortcut(hostTextarea, () => hostTextarea.value, 'Host Workspace');

        const inspectorTextarea = el('textarea', {
            id: 'studentInspectorEditor',
            className: 'code-textarea text-input',
            readOnly: true,
            placeholder: '# Select a student from the sidebar to inspect their code live...'
        });
        if (state.activeCodeOwner && state.codeDocs[state.activeCodeOwner] !== undefined) {
            inspectorTextarea.value = state.codeDocs[state.activeCodeOwner];
        }

        const profInkCanvas = el('canvas', {
            id: 'profInspectorInkCanvas',
            className: 'code-ink-overlay'
        });
        wireInkDrawingCanvas(profInkCanvas);

        const inkToolbar = el('div', { id: 'prof-code-ink-toolbar', className: 'code-ink-toolbar' }, [
            el('button', {
                type: 'button',
                id: 'profToggleAnnotateBtn',
                className: 'code-ink-toggle-btn',
                textContent: 'Draw on Code',
                onClick: () => {
                    if (!state.activeCodeOwner) return;
                    state.codeAnnotateMode = !state.codeAnnotateMode;
                    updateProfInkToolbarState();
                }
            }),
            el('div', { className: 'code-ink-swatches' }, INK_COLORS.map((swatch) =>
                el('button', {
                    type: 'button',
                    className: `code-ink-swatch ${state.codeInkColor === swatch.color ? 'active' : ''}`,
                    style: { backgroundColor: swatch.color },
                    ariaLabel: swatch.label,
                    onClick: (e) => {
                        state.codeInkColor = swatch.color;
                        document.querySelectorAll('.code-ink-swatch').forEach((b) => b.classList.remove('active'));
                        e.currentTarget.classList.add('active');
                    }
                })
            )),
            el('button', {
                type: 'button',
                id: 'profUndoInkBtn',
                className: 'code-ink-action-btn',
                textContent: 'Undo',
                onClick: () => {
                    const target = state.activeCodeOwner;
                    if (!target) return;
                    const arr = getAnnotationsFor(target);
                    if (arr.length === 0) return;
                    const lastId = arr[arr.length - 1].strokeId;
                    state.codeAnnotations[target] = lastId
                        ? arr.filter((s) => s.strokeId !== lastId)
                        : arr.slice(0, -1);
                    redrawInkCanvas(profInkCanvas, target, false);
                    updateProfInkToolbarState();
                    sendMeshEvent('code_annotate', {
                        targetStudent: target,
                        action: 'undo',
                        strokeId: lastId
                    });
                }
            }),
            el('button', {
                type: 'button',
                id: 'profClearInkBtn',
                className: 'code-ink-action-btn',
                textContent: 'Clear Ink',
                onClick: () => {
                    const target = state.activeCodeOwner;
                    if (!target) return;
                    state.codeAnnotations[target] = [];
                    redrawInkCanvas(profInkCanvas, target, false);
                    updateProfInkToolbarState();
                    sendMeshEvent('code_annotate', {
                        targetStudent: target,
                        action: 'clear'
                    });
                }
            })
        ]);

        const inspectorStage = el('div', { className: 'editor-stage' }, [
            inspectorTextarea,
            profInkCanvas
        ]);

        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { textContent: `Host Workspace (${langTag})` }),
                    el('span', { className: 'badge badge-host', textContent: 'Live Host' })
                ]),
                hostTextarea
            ])
        );
        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { id: 'inspector-title', textContent: state.activeCodeOwner ? `Student Inspector: ${state.activeCodeOwner}` : 'Student Inspector: Select a student' }),
                    el('span', { className: 'badge badge-monitor', textContent: 'Classroom Monitor' })
                ]),
                inkToolbar,
                inspectorStage
            ])
        );

        if (typeof ResizeObserver !== 'undefined') {
            inkResizeObserver = new ResizeObserver(() => refreshActiveCodeInk());
            inkResizeObserver.observe(inspectorStage);
        }
    } else {
        const hostVal = state.hostCodeBuffers[state.codeLanguage] ?? state.hostCodeBuffer;
        const studentVal = state.studentCodeBuffers[state.codeLanguage] ?? state.studentCodeBuffer;
        state.hostCodeBuffer = hostVal;
        state.studentCodeBuffer = studentVal;

        const shadowTextarea = el('textarea', {
            id: 'hostShadowEditor',
            className: 'code-textarea text-input',
            readOnly: true,
            placeholder: '# Host code will shadow here live...'
        });
        shadowTextarea.value = hostVal;

        const studentTextarea = el('textarea', {
            id: 'studentCodeEditor',
            className: 'code-textarea text-input',
            spellcheck: 'false',
            placeholder: '# Write your Python 3 or C++17 code here...'
        });
        studentTextarea.value = studentVal;
        studentTextarea.addEventListener('input', () => {
            state.studentCodeBuffers[state.codeLanguage] = studentTextarea.value;
            state.studentCodeBuffer = studentTextarea.value;
            scheduleCodeBroadcast('student', studentTextarea.value);
        });
        studentTextarea.addEventListener('blur', () => {
            if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
            flushCodeBroadcast('student', studentTextarea.value);
        });
        attachRunShortcut(studentTextarea, () => studentTextarea.value, 'Student Workspace');

        const studentInkCanvas = el('canvas', {
            id: 'studentCodeInkCanvas',
            className: 'code-ink-overlay'
        });

        const studentInkControls = el('div', { id: 'student-ink-controls', className: 'student-ink-controls', hidden: true }, [
            el('span', { className: 'badge badge-host', textContent: 'Teacher Notes' }),
            el('button', {
                type: 'button',
                id: 'studentToggleInkBtn',
                className: 'code-ink-action-btn',
                textContent: state.studentInkHidden ? 'Show' : 'Hide',
                onClick: () => {
                    state.studentInkHidden = !state.studentInkHidden;
                    refreshActiveCodeInk();
                }
            }),
            el('button', {
                type: 'button',
                id: 'studentClearInkBtn',
                className: 'code-ink-action-btn',
                textContent: 'Clear Notes',
                onClick: () => {
                    state.codeAnnotations[state.username] = [];
                    state.studentInkHidden = false;
                    refreshActiveCodeInk();
                    sendMeshEvent('code_annotate', {
                        targetStudent: state.username,
                        action: 'clear',
                        clearedBy: state.username
                    });
                }
            })
        ]);

        const studentStage = el('div', { className: 'editor-stage' }, [
            studentTextarea,
            studentInkCanvas
        ]);

        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { textContent: `Host / Professor Live Shadow (${langTag})` }),
                    el('span', { className: 'badge', textContent: 'Live Mirror' })
                ]),
                shadowTextarea
            ])
        );
        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { textContent: `Your Student Workspace (${langTag})` }),
                    studentInkControls,
                    el('span', { className: 'badge badge-editable', textContent: 'Editable' })
                ]),
                studentStage
            ])
        );

        if (typeof ResizeObserver !== 'undefined') {
            inkResizeObserver = new ResizeObserver(() => refreshActiveCodeInk());
            inkResizeObserver.observe(studentStage);
        }
    }

    renderParticipantList();
    updateRunButtonLabels();
    setTimeout(refreshActiveCodeInk, 0);
}

export function clearAllCodeAnnotations(broadcast = false) {
    state.codeAnnotations = {};
    refreshActiveCodeInk();
    if (broadcast && state.role === 'professor') {
        sendMeshEvent('code_annotate', { action: 'clear_all' });
    }
}

export function receiveCodeAnnotation(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.action === 'clear_all') {
        state.codeAnnotations = {};
        refreshActiveCodeInk();
        return;
    }

    const target = typeof payload.targetStudent === 'string' ? payload.targetStudent : '';
    if (!target) return;
    if (state.role !== 'professor' && target !== state.username) return;

    if (payload.action === 'clear') {
        state.codeAnnotations[target] = [];
    } else if (payload.action === 'undo') {
        const arr = getAnnotationsFor(target);
        if (payload.strokeId) {
            state.codeAnnotations[target] = arr.filter((s) => s.strokeId !== payload.strokeId);
        } else {
            arr.pop();
        }
    } else if (payload.action === 'stroke' && payload.stroke) {
        getAnnotationsFor(target).push(payload.stroke);
        if (state.role !== 'professor' && target === state.username) {
            state.studentInkHidden = false;
        }
    }
    refreshActiveCodeInk();
}

export function receiveCodeUpdate(payload) {
    if (!payload || typeof payload.code !== 'string') return;
    const lang = payload.language === 'cpp' ? 'cpp' : (payload.language === 'python' ? 'python' : state.codeLanguage);

    if (payload.role === 'professor') {
        state.hostCodeBuffers[lang] = payload.code;
        if (lang === state.codeLanguage) {
            state.hostCodeBuffer = payload.code;
            const shadow = document.getElementById('hostShadowEditor');
            if (shadow) shadow.value = payload.code;
            const hostEd = document.getElementById('hostCodeEditor');
            if (hostEd && payload.author !== state.username) hostEd.value = payload.code;
        }
    } else if (payload.role === 'student' && typeof payload.author === 'string') {
        state.codeDocs[payload.author] = payload.code;
        renderParticipantList();
        if (state.activeCodeOwner === payload.author) {
            const inspector = document.getElementById('studentInspectorEditor');
            if (inspector) inspector.value = payload.code;
        }
    }
}

export function initCodeLab() {
    const langSelect = document.getElementById('code-language-select');
    langSelect?.addEventListener('change', (e) => {
        state.codeLanguage = e.target.value === 'cpp' ? 'cpp' : 'python';
        renderCodeLab();
        setConsoleOutput({
            statusText: 'Ready',
            statusTone: 'neutral',
            metaText: `Switched to ${state.codeLanguage === 'cpp' ? 'C++17' : 'Python 3'}`,
            outputText: 'Click Run to compile and execute.'
        });
    });

    document.getElementById('runCodeBtn')?.addEventListener('click', () => {
        const isHost = state.role === 'professor';
        const activeCode = isHost
            ? state.hostCodeBuffers[state.codeLanguage]
            : state.studentCodeBuffers[state.codeLanguage];
        executeCodeInSandbox(activeCode, isHost ? 'Host Workspace' : 'Student Workspace');
    });

    document.getElementById('runInspectedBtn')?.addEventListener('click', () => {
        if (state.role !== 'professor' || !state.activeCodeOwner) return;
        const code = state.codeDocs[state.activeCodeOwner] || '';
        executeCodeInSandbox(code, `Student: ${state.activeCodeOwner}`);
    });

    document.getElementById('clearConsoleBtn')?.addEventListener('click', () => {
        setConsoleOutput({
            statusText: 'Ready',
            statusTone: 'neutral',
            metaText: '',
            outputText: ''
        });
    });

    renderCodeLab();
}
