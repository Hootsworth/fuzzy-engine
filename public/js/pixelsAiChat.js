import { state, createDefaultAiSessions } from './state.js';
import { el, clear, renderRichMarkdown } from './dom.js';
import { createIcon } from './icons.js';
import { buildSystemContext, generateOfflineAiResponse, updateAiModeLabels } from './aiAssistant.js';

let isGenerating = false;

function getActiveSession() {
    let session = state.aiSessions.find((s) => s.id === state.activeAiSessionId);
    if (!session) {
        if (state.aiSessions.length === 0) {
            state.aiSessions = createDefaultAiSessions();
        }
        session = state.aiSessions[0];
        state.activeAiSessionId = session.id;
    }
    return session;
}

function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const result = String(reader.result || '');
            const idx = result.indexOf(',');
            resolve(idx >= 0 ? result.slice(idx + 1) : result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

function showCourseDocStatus(msg, isError = false) {
    const status = document.getElementById('course-doc-status');
    if (!status) return;
    if (!msg) {
        status.hidden = true;
        status.textContent = '';
        return;
    }
    status.hidden = false;
    status.className = isError ? 'inline-alert' : 'course-doc-notice';
    status.textContent = msg;
}

export function renderCourseDocsPanel() {
    const isProf = state.role === 'professor';
    const profControls = document.getElementById('course-docs-prof-controls');
    const studentHint = document.getElementById('course-docs-student-hint');
    const listEl = document.getElementById('course-docs-list');
    const countPill = document.getElementById('pixels-ai-docs-pill');

    if (profControls) profControls.hidden = !isProf;
    if (studentHint) studentHint.hidden = isProf;

    const docs = Array.isArray(state.courseDocs) ? state.courseDocs : [];
    if (countPill) {
        countPill.textContent = docs.length > 0
            ? `Course Docs: ${docs.length} active`
            : 'Course Docs: 0';
    }

    if (!listEl) return;
    clear(listEl);

    if (docs.length === 0) {
        listEl.appendChild(
            el('div', {
                className: 'course-doc-empty',
                textContent: isProf
                    ? 'Upload syllabi, lecture notes, or PDFs so Pixels AI answers course-specific questions for all students.'
                    : 'No course documents synced yet from your instructor.'
            })
        );
        return;
    }

    for (const doc of docs) {
        const children = [
            el('div', { className: 'course-doc-info' }, [
                el('span', { className: 'course-doc-title', textContent: doc.title }),
                el('small', { textContent: `${doc.chunkCount} chunks · ${doc.uploadedBy || 'Instructor'}` })
            ])
        ];

        if (isProf) {
            children.push(
                el('button', {
                    type: 'button',
                    className: 'icon-ghost-btn',
                    title: 'Remove course document',
                    onClick: () => deleteCourseDoc(doc.id)
                }, [createIcon('trash', 14)])
            );
        }

        listEl.appendChild(el('div', { className: 'course-doc-item' }, children));
    }
}

export function receiveCourseDocsUpdated(payload) {
    state.courseDocs = Array.isArray(payload?.docs) ? payload.docs : [];
    renderCourseDocsPanel();
}

async function uploadCourseDoc({ title, content, file }) {
    if (state.role !== 'professor') {
        showCourseDocStatus('Only professors can add course documents.', true);
        return;
    }

    showCourseDocStatus('Indexing course material...');
    try {
        const body = {
            title,
            role: state.role,
            uploadedBy: state.username || 'Professor'
        };
        if (file) {
            body.fileBase64 = await readFileAsBase64(file);
            body.mimeType = file.type || 'application/octet-stream';
            if (!body.title) body.title = file.name;
        } else {
            body.content = content;
        }

        const res = await fetch('/api/course-docs', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': state.sessionToken
            },
            body: JSON.stringify(body)
        });
        const data = await res.json();
        if (!res.ok) {
            showCourseDocStatus(data.error || res.statusText, true);
            return;
        }

        state.courseDocs = data.docs || [];
        renderCourseDocsPanel();
        showCourseDocStatus(`Indexed "${data.doc.title}" (${data.doc.chunkCount} chunks) & synced to class.`);
    } catch (err) {
        showCourseDocStatus(`Upload failed: ${err.message}`, true);
    }
}

async function deleteCourseDoc(docId) {
    if (state.role !== 'professor') return;
    try {
        const res = await fetch(`/api/course-docs/${encodeURIComponent(docId)}`, {
            method: 'DELETE',
            headers: {
                'X-Pixels-Token': state.sessionToken,
                'X-Pixels-Role': state.role
            }
        });
        const data = await res.json();
        if (res.ok) {
            state.courseDocs = data.docs || [];
            renderCourseDocsPanel();
            showCourseDocStatus('Removed course document.');
        } else {
            showCourseDocStatus(data.error || res.statusText, true);
        }
    } catch (err) {
        showCourseDocStatus(err.message, true);
    }
}

function renderSessionList() {
    const listEl = document.getElementById('ai-sessions-list');
    if (!listEl) return;
    clear(listEl);

    for (const session of state.aiSessions) {
        const isActive = session.id === state.activeAiSessionId;
        const row = el('div', { className: `ai-session-row ${isActive ? 'active' : ''}` }, [
            el('button', {
                type: 'button',
                className: 'ai-session-select hover-target',
                onClick: () => {
                    state.activeAiSessionId = session.id;
                    renderPixelsAiWorkspace();
                }
            }, [
                createIcon('message', 14),
                el('span', { textContent: session.title })
            ]),
            state.aiSessions.length > 1
                ? el('button', {
                    type: 'button',
                    className: 'icon-ghost-btn',
                    title: 'Delete chat',
                    onClick: () => {
                        state.aiSessions = state.aiSessions.filter((s) => s.id !== session.id);
                        if (state.activeAiSessionId === session.id) {
                            state.activeAiSessionId = state.aiSessions[0].id;
                        }
                        renderPixelsAiWorkspace();
                    }
                }, [createIcon('trash', 13)])
                : null
        ]);
        listEl.appendChild(row);
    }
}

function createNewAiSession() {
    const id = `ai-session-${Date.now()}`;
    state.aiSessions.unshift({
        id,
        title: `New Chat ${state.aiSessions.length + 1}`,
        messages: []
    });
    state.activeAiSessionId = id;
    renderPixelsAiWorkspace();
    document.getElementById('aiWorkspaceInput')?.focus();
}

function renderChatStream() {
    const stream = document.getElementById('pixels-ai-messages');
    const titleEl = document.getElementById('pixels-ai-session-title');
    if (!stream) return;
    clear(stream);

    const session = getActiveSession();
    if (titleEl) titleEl.textContent = session.title;

    if (session.messages.length === 0 && !isGenerating) {
        const starters = [
            { title: 'Course Syllabus & Policies', prompt: 'Summarize the key deadlines and grading policies from our course documents.' },
            { title: 'Debug Code Lab Script', prompt: 'Review my active Code Lab code and suggest improvements or edge-case fixes.' },
            { title: 'Audit FL Fairness & Privacy', prompt: 'Explain our current Federated Learning privacy budget (epsilon) and fairness gaps.' },
            { title: 'Compare Byzantine Defenses', prompt: 'Compare FedAvg, Median, and Krum under poisoning and non-IID client skew.' }
        ];

        const grid = el('div', { className: 'ai-welcome-grid' }, starters.map((st) =>
            el('button', {
                type: 'button',
                className: 'ai-starter-card hover-target',
                onClick: () => sendPixelsAiPrompt(st.prompt)
            }, [
                el('strong', { textContent: st.title }),
                el('span', { textContent: st.prompt })
            ])
        ));

        stream.appendChild(
            el('div', { className: 'ai-empty-state' }, [
                el('h3', { textContent: 'Ask Pixels AI anything about your course or lab.' }),
                el('p', {
                    textContent: state.courseDocs.length > 0
                        ? `${state.courseDocs.length} instructor course document(s) are indexed and ready for grounded answers.`
                        : 'Auto-detects OpenAI (GPT 5.4 nano), Gemini (Gemini 3.8 flash), Meta (Meta spark 1.3 spark contributor), or local backup.'
                }),
                grid
            ])
        );
        return;
    }

    session.messages.forEach((msg, idx) => {
        const isLastAssistant = msg.role === 'assistant' && idx === session.messages.length - 1;
        const bubbleBody = el('div', { className: 'ai-bubble-content' });
        if (msg.role === 'assistant') {
            renderRichMarkdown(bubbleBody, msg.text);
        } else {
            bubbleBody.textContent = msg.text;
        }

        const headerMeta = el('div', { className: 'ai-bubble-meta' }, [
            el('span', {
                textContent: msg.role === 'user'
                    ? (state.username || 'You')
                    : `Pixels AI · ${msg.modelLabel || 'Auto'}`
            }),
            el('span', {
                textContent: msg.timestamp
                    ? new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : ''
            })
        ]);

        const card = el('article', { className: `ai-bubble ${msg.role}` }, [
            headerMeta,
            msg.warning ? el('div', { className: 'ai-warning-note', textContent: msg.warning }) : null,
            bubbleBody
        ]);

        if (Array.isArray(msg.citations) && msg.citations.length > 0) {
            const uniqueTitles = [...new Set(msg.citations.map((c) => c.title))];
            card.appendChild(
                el('div', { className: 'citation-bar' }, [
                    createIcon('book', 13),
                    el('span', { textContent: 'Sources:' }),
                    ...uniqueTitles.map((t) => el('span', { className: 'citation-chip', textContent: t }))
                ])
            );
        }

        if (msg.role === 'assistant') {
            const copyBtn = el('button', {
                type: 'button',
                className: 'ai-msg-action',
                onClick: async () => {
                    try {
                        await navigator.clipboard.writeText(msg.text);
                        copyBtn.textContent = 'Copied';
                        setTimeout(() => {
                            copyBtn.textContent = 'Copy';
                        }, 1200);
                    } catch {
                        // Ignore clipboard error
                    }
                }
            }, [createIcon('copy', 12), 'Copy']);

            const actions = [copyBtn];
            if (isLastAssistant && !isGenerating) {
                actions.push(
                    el('button', {
                        type: 'button',
                        className: 'ai-msg-action',
                        onClick: () => regenerateLastReply()
                    }, [createIcon('refresh', 12), 'Regenerate'])
                );
            }
            card.appendChild(el('div', { className: 'ai-msg-actions' }, actions));
        }

        stream.appendChild(card);
    });

    if (isGenerating) {
        stream.appendChild(
            el('div', { className: 'ai-bubble assistant ai-thinking' }, [
                el('div', { className: 'ai-bubble-meta' }, [el('span', { textContent: 'Pixels AI · Thinking' })]),
                el('div', { className: 'typing-dots' }, [
                    el('span'),
                    el('span'),
                    el('span')
                ])
            ])
        );
    }

    stream.scrollTop = stream.scrollHeight;
}

async function queryBackendAi(promptText, session) {
    isGenerating = true;
    renderChatStream();

    const sendBtn = document.getElementById('aiWorkspaceSendBtn');
    if (sendBtn) sendBtn.disabled = true;

    const historyWindow = session.messages
        .slice(-7, -1)
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text.slice(0, 600)}`)
        .join('\n');

    let sys = state.aiIncludeWorkspaceContext
        ? buildSystemContext()
        : `You are Pixels AI helping ${state.username || 'a user'} (role: ${state.role}).`;
    if (historyWindow) {
        sys += `\n\nRecent conversation context:\n${historyWindow}`;
    }

    const offlineText = generateOfflineAiResponse(promptText);

    try {
        const res = await fetch('/api/ai/generate', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': state.sessionToken
            },
            body: JSON.stringify({
                apiKey: state.aiApiKey,
                system: sys,
                prompt: promptText,
                offlineFallbackText: offlineText
            })
        });
        const data = await res.json();

        if (!res.ok) {
            session.messages.push({
                role: 'assistant',
                text: offlineText,
                modelLabel: 'Built-in Offline Backup',
                warning: data.error || res.statusText,
                timestamp: new Date().toISOString()
            });
        } else {
            if (data.modelLabel) {
                state.aiDetected = {
                    provider: data.provider,
                    modelLabel: data.modelLabel,
                    modelId: data.modelId,
                    detectionMethod: data.detectionMethod
                };
                updateAiModeLabels({
                    modelLabel: data.modelLabel,
                    message: `Active: ${data.modelLabel}`
                });
            }
            session.messages.push({
                role: 'assistant',
                text: data.response || offlineText,
                modelLabel: data.modelLabel || 'Auto',
                citations: data.citations || [],
                warning: data.warning || '',
                timestamp: new Date().toISOString()
            });
        }
    } catch (err) {
        session.messages.push({
            role: 'assistant',
            text: offlineText,
            modelLabel: 'Built-in Offline Backup',
            warning: err.message,
            timestamp: new Date().toISOString()
        });
    } finally {
        isGenerating = false;
        if (sendBtn) sendBtn.disabled = false;
        renderPixelsAiWorkspace();
    }
}

export async function sendPixelsAiPrompt(rawText) {
    const promptText = String(rawText || '').trim();
    if (!promptText || isGenerating) return;

    const session = getActiveSession();
    if (session.messages.length === 0) {
        session.title = promptText.length > 34 ? `${promptText.slice(0, 33)}…` : promptText;
    }

    session.messages.push({
        role: 'user',
        text: promptText,
        timestamp: new Date().toISOString()
    });

    await queryBackendAi(promptText, session);
}

async function regenerateLastReply() {
    if (isGenerating) return;
    const session = getActiveSession();
    if (session.messages.length === 0) return;
    if (session.messages[session.messages.length - 1].role === 'assistant') {
        session.messages.pop();
    }
    const lastUser = [...session.messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    await queryBackendAi(lastUser.text, session);
}

function exportActiveChatMarkdown() {
    const session = getActiveSession();
    const lines = [`# ${session.title}`, ''];
    for (const m of session.messages) {
        lines.push(`## ${m.role === 'user' ? (state.username || 'User') : `Pixels AI (${m.modelLabel || 'Auto'})`}`);
        lines.push('');
        lines.push(m.text);
        if (Array.isArray(m.citations) && m.citations.length > 0) {
            lines.push('');
            lines.push(`Sources: ${[...new Set(m.citations.map((c) => c.title))].join(', ')}`);
        }
        lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${session.id}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function renderPixelsAiWorkspace() {
    renderSessionList();
    renderCourseDocsPanel();
    renderChatStream();
}

export function initPixelsAiChat() {
    document.getElementById('newAiChatBtn')?.addEventListener('click', createNewAiSession);
    document.getElementById('exportAiChatBtn')?.addEventListener('click', exportActiveChatMarkdown);
    document.getElementById('clearAiChatBtn')?.addEventListener('click', () => {
        const session = getActiveSession();
        session.messages = [];
        session.title = 'Course & Research Assistant';
        renderPixelsAiWorkspace();
    });

    const ctxToggle = document.getElementById('aiContextToggle');
    if (ctxToggle) {
        ctxToggle.checked = state.aiIncludeWorkspaceContext;
        ctxToggle.addEventListener('change', () => {
            state.aiIncludeWorkspaceContext = ctxToggle.checked;
        });
    }

    const inputEl = document.getElementById('aiWorkspaceInput');
    const form = document.getElementById('aiWorkspaceForm');
    if (inputEl && form) {
        inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                form.requestSubmit();
            }
        });
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = inputEl.value.trim();
            if (!text) return;
            inputEl.value = '';
            sendPixelsAiPrompt(text);
        });
    }

    const fileInput = document.getElementById('courseDocFileInput');
    fileInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        await uploadCourseDoc({ title: file.name, file });
        fileInput.value = '';
    });

    const noteForm = document.getElementById('courseNoteForm');
    noteForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const titleInput = document.getElementById('courseDocTitleInput');
        const contentInput = document.getElementById('courseDocContentInput');
        const title = titleInput?.value.trim() || '';
        const content = contentInput?.value.trim() || '';
        if (!title || !content) {
            showCourseDocStatus('Enter both a document title and course content.', true);
            return;
        }
        await uploadCourseDoc({ title, content });
        if (titleInput) titleInput.value = '';
        if (contentInput) contentInput.value = '';
    });

    renderPixelsAiWorkspace();
}
