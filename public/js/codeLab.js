import { state } from './state.js';
import { el, clear } from './dom.js';
import { createIcon } from './icons.js';
import { sendMeshEvent } from './network.js';

let debounceTimer = null;
let isRunning = false;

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
}

function attachRunShortcut(textarea, getCodeFn, label) {
    textarea.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            executeCodeInSandbox(getCodeFn(), label);
        }
    });
}

export function renderCodeLab() {
    const isHost = state.role === 'professor';
    const roleChip = document.getElementById('code-role-chip');
    if (roleChip) roleChip.textContent = isHost ? 'Professor / Host' : 'Student';

    const langSelect = document.getElementById('code-language-select');
    if (langSelect) langSelect.value = state.codeLanguage;

    const workspace = document.getElementById('code-workspace-container');
    if (!workspace) return;
    clear(workspace);
    workspace.className = 'dual-editor-grid';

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

        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { textContent: `Host Workspace (${langTag})` }),
                    el('span', { className: 'badge', style: { background: 'var(--accent-2)' }, textContent: 'Live Host' })
                ]),
                hostTextarea
            ])
        );
        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { id: 'inspector-title', textContent: state.activeCodeOwner ? `Student Inspector: ${state.activeCodeOwner}` : 'Student Inspector: Select a student' }),
                    el('span', { className: 'badge', style: { background: 'var(--accent-3)' }, textContent: 'Classroom Monitor' })
                ]),
                inspectorTextarea
            ])
        );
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
                    el('span', { className: 'badge', style: { background: 'var(--accent-4)' }, textContent: 'Editable' })
                ]),
                studentTextarea
            ])
        );
    }

    renderParticipantList();
    updateRunButtonLabels();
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
