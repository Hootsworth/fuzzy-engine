import { state, createDefaultAiSessions } from './state.js';
import { el, clear, renderRichMarkdown } from './dom.js';
import { createIcon } from './icons.js';
import { buildSystemContext, generateOfflineAiResponse, RICH_OUTPUT_INSTRUCTIONS } from './aiAssistant.js';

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
    const studentStatus = document.getElementById('course-docs-student-status');
    const studentLabel = document.getElementById('course-docs-student-label');
    const manageBtn = document.getElementById('openCourseDocsSettingsBtn');
    const profCount = document.getElementById('course-prof-count');
    const listEl = document.getElementById('course-docs-list');
    const headerPill = document.getElementById('pixels-ai-docs-pill');

    if (manageBtn) manageBtn.hidden = !isProf;
    if (studentStatus) studentStatus.hidden = false;

    const docs = isProf && Array.isArray(state.courseDocs) ? state.courseDocs : [];
    const hasDocs = Boolean(state.hasCourseDocs || docs.length > 0);

    if (studentLabel) {
        studentLabel.textContent = hasDocs ? 'Course Materials: Loaded' : 'Course Materials: None';
    }
    if (studentStatus) {
        studentStatus.classList.toggle('loaded', hasDocs);
    }
    if (headerPill) {
        headerPill.hidden = !hasDocs;
        headerPill.textContent = 'Course Materials Active';
    }
    if (profCount) {
        profCount.textContent = String(docs.length);
    }

    if (!isProf || !listEl) {
        if (listEl) clear(listEl);
        return;
    }

    clear(listEl);
    if (docs.length === 0) {
        listEl.appendChild(
            el('div', {
                className: 'course-doc-empty',
                textContent: 'No materials uploaded yet.'
            })
        );
        return;
    }

    for (const doc of docs) {
        listEl.appendChild(
            el('div', { className: 'course-doc-item' }, [
                el('div', { className: 'course-doc-info' }, [
                    el('span', { className: 'course-doc-title', textContent: doc.title }),
                    el('small', { textContent: `${doc.chunkCount} chunks` })
                ]),
                el('button', {
                    type: 'button',
                    className: 'icon-ghost-btn',
                    title: 'Remove document',
                    onClick: () => deleteCourseDoc(doc.id)
                }, [createIcon('trash', 14)])
            ])
        );
    }
}

export function receiveCourseDocsUpdated(payload) {
    state.hasCourseDocs = Boolean(payload?.hasDocs ?? (payload?.docs?.length > 0));
    state.courseDocs = state.role === 'professor' && Array.isArray(payload?.docs)
        ? payload.docs
        : [];
    renderCourseDocsPanel();
}

async function uploadCourseDoc({ title, content, file }) {
    if (state.role !== 'professor') {
        showCourseDocStatus('Only professors can add course documents.', true);
        return;
    }

    showCourseDocStatus('Indexing...');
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
        state.hasCourseDocs = state.courseDocs.length > 0;
        renderCourseDocsPanel();
        showCourseDocStatus(`Added "${data.doc.title}".`);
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
            state.hasCourseDocs = state.courseDocs.length > 0;
            renderCourseDocsPanel();
            showCourseDocStatus('Removed.');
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
        title: `Chat ${state.aiSessions.length + 1}`,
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

    const inner = el('div', { className: 'ai-messages-inner' });

    if (session.messages.length === 0 && !isGenerating) {
        const starters = [
            'What are the key course deadlines and grading rules?',
            'Review my active Code Lab code',
            'Explain our current FL fairness and privacy metrics',
            'Compare FedAvg vs Krum under poisoning'
        ];

        inner.appendChild(
            el('div', { className: 'ai-empty-state minimal' }, [
                el('h3', { textContent: 'How can I help?' }),
                el('div', { className: 'ai-starter-pills' }, starters.map((prompt) =>
                    el('button', {
                        type: 'button',
                        className: 'ai-starter-pill hover-target',
                        textContent: prompt,
                        onClick: () => sendPixelsAiPrompt(prompt)
                    })
                ))
            ])
        );
        stream.appendChild(inner);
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

        const card = el('article', { className: `ai-bubble minimal ${msg.role}` }, [
            msg.role === 'assistant'
                ? el('div', { className: 'ai-bubble-label', textContent: 'Pixels AI' })
                : null,
            msg.warning ? el('div', { className: 'ai-warning-note', textContent: msg.warning }) : null,
            bubbleBody
        ]);

        if (msg.role === 'assistant' && msg.grounded) {
            if (state.role === 'professor' && Array.isArray(msg.citations) && msg.citations.length > 0) {
                const uniqueTitles = [...new Set(msg.citations.map((c) => c.title))];
                card.appendChild(
                    el('div', { className: 'citation-bar' }, [
                        createIcon('book', 12),
                        ...uniqueTitles.map((t) => el('span', { className: 'citation-chip', textContent: t }))
                    ])
                );
            } else {
                card.appendChild(
                    el('div', { className: 'citation-bar' }, [
                        createIcon('book', 12),
                        el('span', { textContent: 'Grounded in course materials' })
                    ])
                );
            }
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
                    }, [createIcon('refresh', 12), 'Retry'])
                );
            }
            card.appendChild(el('div', { className: 'ai-msg-actions' }, actions));
        }

        inner.appendChild(card);
    });

    if (isGenerating) {
        inner.appendChild(
            el('div', { className: 'ai-bubble minimal assistant ai-thinking' }, [
                el('div', { className: 'ai-bubble-label', textContent: 'Pixels AI' }),
                el('div', { className: 'typing-dots' }, [
                    el('span'),
                    el('span'),
                    el('span')
                ])
            ])
        );
    }

    stream.appendChild(inner);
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
        : `You are Pixels AI helping ${state.username || 'a user'} (role: ${state.role}).\n\n${RICH_OUTPUT_INSTRUCTIONS}`;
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
                role: state.role,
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
                grounded: false,
                citations: [],
                warning: data.error || res.statusText,
                timestamp: new Date().toISOString()
            });
        } else {
            session.messages.push({
                role: 'assistant',
                text: data.response || offlineText,
                grounded: Boolean(data.grounded),
                citations: state.role === 'professor' ? (data.citations || []) : [],
                warning: data.warning || '',
                timestamp: new Date().toISOString()
            });
        }
    } catch (err) {
        session.messages.push({
            role: 'assistant',
            text: offlineText,
            grounded: false,
            citations: [],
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
        session.title = promptText.length > 28 ? `${promptText.slice(0, 27)}…` : promptText;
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
        lines.push(`## ${m.role === 'user' ? (state.username || 'User') : 'Pixels AI'}`);
        lines.push('');
        lines.push(m.text);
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

export function exportAllAiChatsMarkdown() {
    const lines = ['# Pixels AI Session Archive', ''];
    for (const session of state.aiSessions) {
        lines.push(`## ${session.title}`);
        lines.push('');
        for (const m of session.messages) {
            lines.push(`### ${m.role === 'user' ? (state.username || 'User') : 'Pixels AI'}`);
            lines.push(m.text);
            lines.push('');
        }
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pixels-ai-all-chats.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function clearAllAiChats() {
    state.aiSessions = createDefaultAiSessions();
    state.activeAiSessionId = state.aiSessions[0].id;
    renderPixelsAiWorkspace();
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
        session.title = 'New Chat';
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
        const supportsFieldSizing = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
        const syncComposerHeight = () => {
            if (supportsFieldSizing) return;
            inputEl.style.height = 'auto';
            inputEl.style.height = `${Math.min(inputEl.scrollHeight, 160)}px`;
        };
        if (!supportsFieldSizing) {
            inputEl.addEventListener('input', syncComposerHeight);
        }
        inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                form.requestSubmit();
            }
        });
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = inputEl.value.trim();
            if (!text) return;
            inputEl.value = '';
            if (!supportsFieldSizing) {
                inputEl.style.height = 'auto';
            }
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
            showCourseDocStatus('Enter both a title and content.', true);
            return;
        }
        await uploadCourseDoc({ title, content });
        if (titleInput) titleInput.value = '';
        if (contentInput) contentInput.value = '';
    });

    renderPixelsAiWorkspace();
}
