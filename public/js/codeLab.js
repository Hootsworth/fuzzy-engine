import { state } from './state.js';
import { el, clear } from './dom.js';
import { sendMeshEvent } from './network.js';

let debounceTimer = null;

function flushCodeBroadcast(roleType, code) {
    sendMeshEvent('code_update', {
        author: state.username,
        role: roleType,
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

export function renderParticipantList() {
    const list = document.getElementById('editor-list');
    if (!list) return;
    clear(list);

    const isHost = state.role === 'professor';
    list.appendChild(
        el('div', { className: `editor-tab ${isHost ? 'active' : ''}` }, [
            '⚡ Professor (Host)',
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
                `🎓 ${name}`,
                el('small', { textContent: 'Click to inspect code' })
            ]);
            list.appendChild(btn);
        } else {
            list.appendChild(
                el('div', { className: 'editor-tab' }, [
                    `🎓 ${name}`,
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

    const title = document.getElementById('inspector-title');
    if (title) title.textContent = `Student Inspector: ${studentName}`;

    const inspector = document.getElementById('studentInspectorEditor');
    if (inspector) {
        inspector.value = state.codeDocs[studentName] || '// No code written yet.';
    }
}

export function renderCodeLab() {
    const isHost = state.role === 'professor';
    const roleChip = document.getElementById('code-role-chip');
    if (roleChip) roleChip.textContent = isHost ? 'Professor / Host' : 'Student';

    const workspace = document.getElementById('code-workspace-container');
    if (!workspace) return;
    clear(workspace);
    workspace.className = 'dual-editor-grid';

    if (isHost) {
        const hostTextarea = el('textarea', {
            id: 'hostCodeEditor',
            className: 'code-textarea text-input',
            spellcheck: 'false'
        });
        hostTextarea.value = state.hostCodeBuffer;
        hostTextarea.addEventListener('input', () => {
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

        const inspectorTextarea = el('textarea', {
            id: 'studentInspectorEditor',
            className: 'code-textarea text-input',
            readOnly: true,
            placeholder: '// Select a student from the sidebar to inspect their code live...'
        });
        if (state.activeCodeOwner && state.codeDocs[state.activeCodeOwner] !== undefined) {
            inspectorTextarea.value = state.codeDocs[state.activeCodeOwner];
        }

        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { textContent: 'Host Workspace (Broadcasting Live Shadow)' }),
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
        const shadowTextarea = el('textarea', {
            id: 'hostShadowEditor',
            className: 'code-textarea text-input',
            readOnly: true,
            placeholder: '// Host code will shadow here live...'
        });
        shadowTextarea.value = state.hostCodeBuffer;

        const studentTextarea = el('textarea', {
            id: 'studentCodeEditor',
            className: 'code-textarea text-input',
            spellcheck: 'false',
            placeholder: '// Write your code here...'
        });
        studentTextarea.value = state.studentCodeBuffer;
        studentTextarea.addEventListener('input', () => {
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

        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { textContent: 'Host / Professor Live Shadow' }),
                    el('span', { className: 'badge', textContent: 'Live Mirror' })
                ]),
                shadowTextarea
            ])
        );
        workspace.appendChild(
            el('div', { className: 'editor-container' }, [
                el('div', { className: 'editor-badge-header' }, [
                    el('span', { textContent: 'Your Student Workspace' }),
                    el('span', { className: 'badge', style: { background: 'var(--accent-4)' }, textContent: 'Editable' })
                ]),
                studentTextarea
            ])
        );
    }

    renderParticipantList();
}

export function receiveCodeUpdate(payload) {
    if (!payload || typeof payload.code !== 'string') return;
    if (payload.role === 'professor') {
        state.hostCodeBuffer = payload.code;
        const shadow = document.getElementById('hostShadowEditor');
        if (shadow) shadow.value = payload.code;
        const hostEd = document.getElementById('hostCodeEditor');
        if (hostEd && payload.author !== state.username) hostEd.value = payload.code;
    } else if (payload.role === 'student' && typeof payload.author === 'string') {
        state.codeDocs[payload.author] = payload.code;
        renderParticipantList();
        if (state.activeCodeOwner === payload.author) {
            const inspector = document.getElementById('studentInspectorEditor');
            if (inspector) inspector.value = payload.code;
        }
    }
}
