import { state, resetSessionState } from './state.js';
import { initCursor, applyCursorMode } from './cursor.js';
import {
    connectLocalBackend,
    sendLocal,
    renderDiscoveredLans,
    updateNodeStatus
} from './network.js';
import {
    initPixelsAiChat,
    renderPixelsAiWorkspace,
    receiveCourseDocsUpdated,
    exportAllAiChatsMarkdown,
    clearAllAiChats
} from './pixelsAiChat.js';
import {
    initFeed,
    receiveFeedPost,
    receiveFeedReaction,
    receiveFeedReply,
    renderFeedReset,
    renderFeedStream
} from './feed.js';
import {
    renderCodeLab,
    receiveCodeUpdate,
    receiveCodeAnnotation,
    clearAllCodeAnnotations,
    applyCodeEditorPreferences,
    initCodeLab
} from './codeLab.js';
import { createIcon } from './icons.js';
import { clear } from './dom.js';
import {
    initFederatedLab,
    receiveFederatedUpdate,
    receiveGlobalModel,
    drawLossChart,
    updateFlUI
} from './federated.js';
import {
    initCanvas,
    resizeCanvas,
    clearCanvasLocal,
    remoteDraw,
    updateRemoteCursor,
    updateBlackboardLockUI
} from './canvas.js';
import { initAiAssistant, syncAiDetectionBadge } from './aiAssistant.js';
import { initResearchLab, drawResearchChart, refreshAuditLedger, renderAuditLedger } from './researchLab.js';

function showLoginError(msg) {
    const box = document.getElementById('login-error');
    if (!box) return;
    if (!msg) {
        box.hidden = true;
        box.textContent = '';
    } else {
        box.hidden = false;
        box.textContent = msg;
    }
}

function setRoleSelection(role) {
    const cleanRole = role === 'professor' ? 'professor' : 'student';
    state.role = cleanRole;
    const roleInput = document.getElementById('roleInput');
    if (roleInput) roleInput.value = cleanRole;
    document.querySelectorAll('[data-role-choice]').forEach((btn) => {
        const active = btn.dataset.roleChoice === cleanRole;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function setLoginTab(tabId, btn) {
    document.querySelectorAll('.login-tab').forEach((el) => el.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.login-tab-content').forEach((el) => el.classList.remove('active'));
    document.getElementById(tabId)?.classList.add('active');
    if (tabId === 'host-tab') {
        setRoleSelection('professor');
    }
    showLoginError('');
}

let lastWorkspaceView = 'chat';

function applyUiDensity() {
    document.body.classList.toggle('density-compact', state.uiDensity === 'compact');
}

function enterAppShell() {
    const displayUser = document.getElementById('display-user');
    if (displayUser) {
        displayUser.textContent = `${state.username} (${state.role === 'professor' ? 'Host' : 'Student'})`;
    }

    document.getElementById('login-view')?.classList.remove('active');
    setTimeout(() => {
        document.getElementById('app-shell')?.classList.add('active');
        applyUiDensity();
        applyCodeEditorPreferences();
        updateSettingsUI();
        updateBlackboardLockUI();
        renderPixelsAiWorkspace();
        renderFeedReset();
        clearCanvasLocal();
        renderCodeLab();
        updateFlUI();
        drawLossChart();
    }, 300);
}

function joinDiscoveredLan(ip, port) {
    const handle = document.getElementById('usernameInput')?.value.trim() || '';
    if (!handle) {
        showLoginError('Please enter your Handle before joining a LAN server.');
        return;
    }
    showLoginError('');
    state.username = handle;
    state.role = document.getElementById('roleInput')?.value || 'student';

    sendLocal({
        type: 'JOIN_LAN',
        username: state.username,
        role: state.role,
        ip,
        port
    });
    enterAppShell();
}

function disconnect() {
    sendLocal({ type: 'DISCONNECT' });
    resetSessionState();
    document.getElementById('app-shell')?.classList.remove('active');
    setTimeout(() => {
        document.getElementById('login-view')?.classList.add('active');
    }, 300);
}

function navigate(sectionId, navElement = null) {
    if (sectionId !== 'settings') {
        lastWorkspaceView = sectionId;
    }
    state.activeView = sectionId;
    document.querySelectorAll('.nav-item').forEach((el) => el.classList.remove('active'));
    if (navElement) {
        navElement.classList.add('active');
    } else {
        document.querySelector(`.nav-item[data-nav="${sectionId}"]`)?.classList.add('active');
    }
    document.querySelectorAll('.content-section').forEach((el) => el.classList.remove('active'));
    document.getElementById(`${sectionId}-view`)?.classList.add('active');

    if (sectionId === 'chat') renderPixelsAiWorkspace();
    if (sectionId === 'feed') renderFeedStream();
    if (sectionId === 'canvas') {
        updateBlackboardLockUI();
        resizeCanvas();
    }
    if (sectionId === 'code') renderCodeLab();
    if (sectionId === 'federated') setTimeout(drawLossChart, 60);
    if (sectionId === 'research') {
        setTimeout(drawResearchChart, 60);
        refreshAuditLedger();
    }
    if (sectionId === 'settings') {
        updateSettingsUI();
        syncAiDetectionBadge(state.aiApiKey);
    }
}

function selectSettingsTab(tabKey) {
    const isProf = state.role === 'professor';
    const safeTab = (!isProf && (tabKey === 'classroom' || tabKey === 'course-docs'))
        ? 'general'
        : tabKey;

    document.querySelectorAll('.settings-nav-item[data-settings-tab]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.settingsTab === safeTab);
    });
    document.querySelectorAll('.settings-pane[data-settings-pane]').forEach((pane) => {
        pane.classList.toggle('active', pane.dataset.settingsPane === safeTab);
    });
}

function openSettingsView(tabKey = 'general') {
    navigate('settings');
    selectSettingsTab(tabKey);
}

function showSharePolicyStatus(msg, isError = false) {
    const box = document.getElementById('prof-ai-share-status');
    if (!box) return;
    if (!msg) {
        box.hidden = true;
        box.textContent = '';
        return;
    }
    box.hidden = false;
    box.className = isError ? 'inline-alert' : 'course-doc-notice';
    box.textContent = msg;
}

async function pushClassroomPolicy(patch) {
    if (state.role !== 'professor' || !state.sessionToken) return null;
    try {
        const res = await fetch('/api/classroom/policy', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': state.sessionToken,
                'X-Pixels-Role': state.role
            },
            body: JSON.stringify({
                ...patch,
                role: state.role
            })
        });
        const data = await res.json();
        if (!res.ok) {
            showSharePolicyStatus(data.error || res.statusText, true);
            return null;
        }
        if (data.policy) {
            state.classroomPolicy = data.policy;
            updateSettingsUI();
            updateBlackboardLockUI();
        }
        return data.policy || null;
    } catch (err) {
        showSharePolicyStatus(err.message, true);
        return null;
    }
}

function updateSettingsUI() {
    const isProf = state.role === 'professor';
    document.getElementById('cursor-btn-circle')?.classList.toggle('active', state.cursorMode === 'circle');
    document.getElementById('cursor-btn-basic')?.classList.toggle('active', state.cursorMode === 'basic');

    document.querySelectorAll('[data-ui-density]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.uiDensity === state.uiDensity);
    });

    const fontSelect = document.getElementById('settingsCodeFontSize');
    if (fontSelect) fontSelect.value = String(state.codeFontSize || 14);
    const tabSelect = document.getElementById('settingsCodeTabSize');
    if (tabSelect) tabSelect.value = String(state.codeTabSize || 2);

    const profileSummary = document.getElementById('settings-profile-summary');
    if (profileSummary) {
        profileSummary.textContent = state.username
            ? `${state.username} (${isProf ? 'Instructor / Host' : 'Student'})`
            : 'Not connected';
    }

    const navClassroom = document.getElementById('settings-nav-classroom');
    const navCourseDocs = document.getElementById('settings-nav-course-docs');
    const profShareCard = document.getElementById('prof-ai-share-card');
    const studentShareCard = document.getElementById('student-ai-share-card');
    if (navClassroom) navClassroom.hidden = !isProf;
    if (navCourseDocs) navCourseDocs.hidden = !isProf;
    if (profShareCard) profShareCard.hidden = !isProf;
    if (studentShareCard) studentShareCard.hidden = isProf;

    const keyInput = document.getElementById('aiApiKeyInput');
    if (keyInput && keyInput.value !== state.aiApiKey) {
        keyInput.value = state.aiApiKey;
    }
    const loginKeyInput = document.getElementById('loginApiKeyInput');
    if (loginKeyInput && loginKeyInput.value !== state.aiApiKey) {
        loginKeyInput.value = state.aiApiKey;
    }

    const policy = state.classroomPolicy || {};
    const shared = policy.sharedAi || {};
    const shareToggle = document.getElementById('shareAiEnabledToggle');
    if (shareToggle) shareToggle.checked = Boolean(shared.enabled);

    const perMinInput = document.getElementById('shareAiPerMinInput');
    if (perMinInput && document.activeElement !== perMinInput) {
        perMinInput.value = String(shared.perStudentPerMin ?? 5);
    }
    const perSessionInput = document.getElementById('shareAiPerSessionInput');
    if (perSessionInput && document.activeElement !== perSessionInput) {
        perSessionInput.value = String(shared.perStudentSessionCap ?? 25);
    }
    const classCapInput = document.getElementById('shareAiClassCapInput');
    if (classCapInput && document.activeElement !== classCapInput) {
        classCapInput.value = String(shared.classroomSessionCap ?? 150);
    }
    const maxTokensInput = document.getElementById('shareAiMaxTokensInput');
    if (maxTokensInput && document.activeElement !== maxTokensInput) {
        maxTokensInput.value = String(shared.maxOutputTokens ?? 2048);
    }

    const shareBadge = document.getElementById('prof-ai-share-badge');
    if (shareBadge) {
        shareBadge.textContent = shared.enabled
            ? (shared.hasKey ? 'Sharing Active' : 'Enabled (No Key Set)')
            : 'Disabled';
    }

    const profUsage = document.getElementById('prof-ai-usage-summary');
    if (profUsage) {
        profUsage.textContent = `Shared usage: ${shared.classroomUsed ?? 0} / ${shared.classroomSessionCap ?? 150} requests across ${shared.activeStudents ?? 0} students.`;
    }

    const studentShareStatus = document.getElementById('student-ai-share-status');
    if (studentShareStatus) {
        if (shared.enabled && shared.hasKey) {
            studentShareStatus.textContent = `Instructor shared AI active · Limits: ${shared.perStudentPerMin}/min · Remaining this session: ${shared.studentRemaining ?? shared.perStudentSessionCap}/${shared.perStudentSessionCap}`;
        } else {
            studentShareStatus.textContent = 'Instructor shared AI is inactive.';
        }
    }

    const bbToggle = document.getElementById('settingsBlackboardLockToggle');
    if (bbToggle) bbToggle.checked = Boolean(policy.blackboardLocked);
    const bbBadge = document.getElementById('settings-bb-lock-badge');
    if (bbBadge) bbBadge.textContent = policy.blackboardLocked ? 'View-Only for Students' : 'Students Can Draw';
}

function initSettings() {
    document.getElementById('openSettingsBtn')?.addEventListener('click', () => openSettingsView('general'));
    document.getElementById('openCourseDocsSettingsBtn')?.addEventListener('click', () => openSettingsView('course-docs'));
    document.getElementById('settingsBackBtn')?.addEventListener('click', () => {
        navigate(lastWorkspaceView || 'chat');
    });

    document.querySelectorAll('.settings-nav-item[data-settings-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
            selectSettingsTab(btn.dataset.settingsTab);
        });
    });

    document.querySelectorAll('[data-cursor-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.cursorMode = btn.dataset.cursorMode;
            localStorage.setItem('pixels_cursor_mode', state.cursorMode);
            applyCursorMode();
            updateSettingsUI();
        });
    });

    document.querySelectorAll('[data-ui-density]').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.uiDensity = btn.dataset.uiDensity === 'compact' ? 'compact' : 'comfortable';
            localStorage.setItem('pixels_ui_density', state.uiDensity);
            applyUiDensity();
            updateSettingsUI();
        });
    });

    document.getElementById('settingsCodeFontSize')?.addEventListener('change', (e) => {
        state.codeFontSize = Number.parseInt(e.target.value, 10) || 14;
        localStorage.setItem('pixels_code_font_size', String(state.codeFontSize));
        applyCodeEditorPreferences();
    });

    document.getElementById('settingsCodeTabSize')?.addEventListener('change', (e) => {
        state.codeTabSize = Number.parseInt(e.target.value, 10) || 2;
        localStorage.setItem('pixels_code_tab_size', String(state.codeTabSize));
        applyCodeEditorPreferences();
    });

    const keyInput = document.getElementById('aiApiKeyInput');
    keyInput?.addEventListener('input', () => {
        const val = keyInput.value.trim();
        state.aiApiKey = val;
        localStorage.setItem('pixels_ai_api_key', val);
        const loginKeyInput = document.getElementById('loginApiKeyInput');
        if (loginKeyInput) loginKeyInput.value = val;
        syncAiDetectionBadge(val);
    });

    document.getElementById('toggleApiKeyVisibilityBtn')?.addEventListener('click', () => {
        if (!keyInput) return;
        const isHidden = keyInput.type === 'password';
        keyInput.type = isHidden ? 'text' : 'password';
        const btn = document.getElementById('toggleApiKeyVisibilityBtn');
        if (btn) btn.textContent = isHidden ? 'Hide' : 'Show';
    });

    document.getElementById('clearApiKeyBtn')?.addEventListener('click', async () => {
        state.aiApiKey = '';
        localStorage.removeItem('pixels_ai_api_key');
        if (keyInput) keyInput.value = '';
        const loginKeyInput = document.getElementById('loginApiKeyInput');
        if (loginKeyInput) loginKeyInput.value = '';
        const statusDiv = document.getElementById('ai-test-status');
        if (statusDiv) statusDiv.textContent = '';
        syncAiDetectionBadge('');
        if (state.role === 'professor') {
            await pushClassroomPolicy({ apiKey: '' });
        }
    });

    document.getElementById('saveSettingsBtn')?.addEventListener('click', async () => {
        const val = document.getElementById('aiApiKeyInput')?.value.trim() || '';
        state.aiApiKey = val;
        localStorage.setItem('pixels_cursor_mode', state.cursorMode);
        localStorage.setItem('pixels_ai_api_key', val);
        const loginKeyInput = document.getElementById('loginApiKeyInput');
        if (loginKeyInput) loginKeyInput.value = val;

        applyCursorMode();
        applyUiDensity();
        applyCodeEditorPreferences();
        updateSettingsUI();
        syncAiDetectionBadge(val);
        if (state.role === 'professor') {
            await pushClassroomPolicy({ apiKey: val });
        }
    });

    document.getElementById('saveAiSharePolicyBtn')?.addEventListener('click', async () => {
        const enabled = Boolean(document.getElementById('shareAiEnabledToggle')?.checked);
        const apiKey = document.getElementById('aiApiKeyInput')?.value.trim() ?? state.aiApiKey;
        state.aiApiKey = apiKey;
        localStorage.setItem('pixels_ai_api_key', apiKey);

        if (enabled && !apiKey) {
            showSharePolicyStatus('Paste a Personal AI API Key above before sharing it with students.', true);
            return;
        }

        const updated = await pushClassroomPolicy({
            apiKey,
            sharedAi: {
                enabled,
                perStudentPerMin: document.getElementById('shareAiPerMinInput')?.value,
                perStudentSessionCap: document.getElementById('shareAiPerSessionInput')?.value,
                classroomSessionCap: document.getElementById('shareAiClassCapInput')?.value,
                maxOutputTokens: document.getElementById('shareAiMaxTokensInput')?.value
            }
        });
        if (updated) {
            showSharePolicyStatus(
                updated.sharedAi.enabled
                    ? `Sharing enabled (${updated.sharedAi.perStudentPerMin}/min, ${updated.sharedAi.perStudentSessionCap}/student cap).`
                    : 'Shared API key disabled for students.'
            );
        }
    });

    document.getElementById('resetAiUsageBtn')?.addEventListener('click', async () => {
        const updated = await pushClassroomPolicy({ resetUsage: true });
        if (updated) {
            showSharePolicyStatus('Shared AI quota counters reset to 0.');
        }
    });

    document.getElementById('settingsBlackboardLockToggle')?.addEventListener('change', async (e) => {
        await pushClassroomPolicy({ blackboardLocked: Boolean(e.target.checked) });
    });

    document.getElementById('toggleBlackboardLockBtn')?.addEventListener('click', async () => {
        const nextLocked = !Boolean(state.classroomPolicy?.blackboardLocked);
        await pushClassroomPolicy({ blackboardLocked: nextLocked });
    });

    document.getElementById('clearAllCodeInkBtn')?.addEventListener('click', () => {
        clearAllCodeAnnotations(true);
    });

    document.getElementById('settingsExportAllChatsBtn')?.addEventListener('click', exportAllAiChatsMarkdown);
    document.getElementById('settingsClearAllChatsBtn')?.addEventListener('click', clearAllAiChats);
    document.getElementById('settingsDisconnectBtn')?.addEventListener('click', disconnect);

    document.getElementById('testAiKeyBtn')?.addEventListener('click', async () => {
        const statusDiv = document.getElementById('ai-test-status');
        if (!statusDiv) return;
        statusDiv.textContent = 'Detecting & verifying API key...';
        statusDiv.style.color = 'var(--text-color)';

        const apiKey = document.getElementById('aiApiKeyInput')?.value.trim() || '';

        try {
            const res = await fetch('/api/ai/detect', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Pixels-Token': state.sessionToken
                },
                body: JSON.stringify({ apiKey, verify: true })
            });
            const data = await res.json();
            clear(statusDiv);
            if (!res.ok || !data.ok) {
                statusDiv.appendChild(createIcon('alert', 14));
                statusDiv.appendChild(document.createTextNode(` ${data.message || data.error || res.statusText}`));
                statusDiv.style.color = '#f87171';
            } else {
                statusDiv.appendChild(createIcon('check', 14));
                statusDiv.appendChild(document.createTextNode(` ${data.message}`));
                statusDiv.style.color = '#00d992';
                syncAiDetectionBadge(apiKey);
            }
        } catch (err) {
            clear(statusDiv);
            statusDiv.appendChild(createIcon('alert', 14));
            statusDiv.appendChild(document.createTextNode(` Verification failed: ${err.message}`));
            statusDiv.style.color = '#f87171';
        }
    });

    updateSettingsUI();
}

function handleBackendMessage(data) {
    if (!data || typeof data !== 'object') return;
    switch (data.type) {
        case 'STATUS':
            updateNodeStatus(data.payload);
            syncAiDetectionBadge(state.aiApiKey);
            break;
        case 'DISCOVERED_LANS':
            state.discoveredLans = data.payload?.lans || [];
            renderDiscoveredLans(joinDiscoveredLan);
            break;
        case 'AUDIT_ENTRY':
            if (data.payload) {
                state.auditLedger.entries.push(data.payload);
                if (state.activeView === 'research') {
                    renderAuditLedger();
                }
            }
            break;
        case 'COURSE_DOCS_UPDATED':
            receiveCourseDocsUpdated(data.payload);
            break;
        case 'CLASSROOM_POLICY_UPDATED':
            if (data.payload) {
                state.classroomPolicy = data.payload;
                updateSettingsUI();
                updateBlackboardLockUI();
            }
            break;
        case 'RECV_MSG': {
            const { eventType, payload, verified } = data;
            if (eventType === 'feed') receiveFeedPost(payload, false, Boolean(verified));
            else if (eventType === 'feed_react') receiveFeedReaction(payload);
            else if (eventType === 'feed_reply') receiveFeedReply(payload);
            else if (eventType === 'draw') remoteDraw(payload);
            else if (eventType === 'cursor') updateRemoteCursor(payload);
            else if (eventType === 'code_update') receiveCodeUpdate(payload);
            else if (eventType === 'code_annotate') receiveCodeAnnotation(payload);
            else if (eventType === 'fl_update') receiveFederatedUpdate(payload);
            else if (eventType === 'fl_global') receiveGlobalModel(payload);
            break;
        }
        default:
            break;
    }
}

function initLogin() {
    document.querySelectorAll('[data-role-choice]').forEach((btn) => {
        btn.addEventListener('click', () => {
            setRoleSelection(btn.dataset.roleChoice);
        });
    });

    const loginKeyInput = document.getElementById('loginApiKeyInput');
    if (loginKeyInput) {
        loginKeyInput.value = state.aiApiKey;
        loginKeyInput.addEventListener('input', () => {
            const val = loginKeyInput.value.trim();
            state.aiApiKey = val;
            localStorage.setItem('pixels_ai_api_key', val);
            const settingsInput = document.getElementById('aiApiKeyInput');
            if (settingsInput) settingsInput.value = val;
            syncAiDetectionBadge(val);
        });
    }

    document.querySelectorAll('.login-tab[data-login-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
            setLoginTab(btn.dataset.loginTab, btn);
        });
    });

    document.getElementById('hostLanForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const handle = document.getElementById('usernameInput')?.value.trim() || '';
        const lanName = document.getElementById('lanHostInput')?.value.trim() || '';

        if (!handle) {
            showLoginError('Please enter your name or handle first.');
            return;
        }
        if (!lanName) {
            showLoginError('Please give your room a name.');
            return;
        }

        showLoginError('');
        state.username = handle;
        setRoleSelection('professor');

        sendLocal({
            type: 'START_LAN_SERVER',
            username: state.username,
            lanName
        });
        enterAppShell();
    });

    document.getElementById('directJoinForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const handle = document.getElementById('usernameInput')?.value.trim() || '';
        const ip = document.getElementById('directIpInput')?.value.trim() || '127.0.0.1';
        const port = parseInt(document.getElementById('directPortInput')?.value.trim() || '', 10);

        if (!handle) {
            showLoginError('Please enter your Handle first.');
            return;
        }
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            showLoginError('Please enter a valid port number (1–65535).');
            return;
        }

        showLoginError('');
        state.username = handle;
        state.role = document.getElementById('roleInput')?.value || 'student';

        sendLocal({
            type: 'JOIN_LAN',
            username: state.username,
            role: state.role,
            ip,
            port
        });
        enterAppShell();
    });
}

function initNavigation() {
    document.querySelectorAll('.nav-item[data-nav]').forEach((btn) => {
        btn.addEventListener('click', () => {
            navigate(btn.dataset.nav, btn);
        });
    });

    document.getElementById('disconnectBtn')?.addEventListener('click', disconnect);
}

function bootstrap() {
    initCursor();
    applyUiDensity();
    applyCodeEditorPreferences();
    initLogin();
    initNavigation();
    initSettings();
    initPixelsAiChat();
    initFeed();
    initCodeLab();
    initCanvas();
    initFederatedLab();
    initResearchLab();
    initAiAssistant();
    connectLocalBackend(handleBackendMessage);
}

document.addEventListener('DOMContentLoaded', bootstrap);
