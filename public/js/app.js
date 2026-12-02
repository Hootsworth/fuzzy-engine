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
    receiveCourseDocsUpdated
} from './pixelsAiChat.js';
import {
    initFeed,
    receiveFeedPost,
    receiveFeedReaction,
    receiveFeedReply,
    renderFeedReset,
    renderFeedStream
} from './feed.js';
import { renderCodeLab, receiveCodeUpdate, initCodeLab } from './codeLab.js';
import { createIcon } from './icons.js';
import { clear } from './dom.js';
import {
    initFederatedLab,
    receiveFederatedUpdate,
    receiveGlobalModel,
    drawLossChart,
    updateFlUI
} from './federated.js';
import { initCanvas, resizeCanvas, clearCanvasLocal, remoteDraw, updateRemoteCursor } from './canvas.js';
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

function enterAppShell() {
    const displayUser = document.getElementById('display-user');
    if (displayUser) {
        displayUser.textContent = `${state.username} (${state.role === 'professor' ? 'Host' : 'Student'})`;
    }

    document.getElementById('login-view')?.classList.remove('active');
    setTimeout(() => {
        document.getElementById('app-shell')?.classList.add('active');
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

function navigate(sectionId, navElement) {
    state.activeView = sectionId;
    document.querySelectorAll('.nav-item').forEach((el) => el.classList.remove('active'));
    navElement.classList.add('active');
    document.querySelectorAll('.content-section').forEach((el) => el.classList.remove('active'));
    document.getElementById(`${sectionId}-view`)?.classList.add('active');

    if (sectionId === 'chat') renderPixelsAiWorkspace();
    if (sectionId === 'feed') renderFeedStream();
    if (sectionId === 'canvas') resizeCanvas();
    if (sectionId === 'code') renderCodeLab();
    if (sectionId === 'federated') setTimeout(drawLossChart, 60);
    if (sectionId === 'research') {
        setTimeout(drawResearchChart, 60);
        refreshAuditLedger();
    }
}

function updateSettingsUI() {
    document.getElementById('cursor-btn-circle')?.classList.toggle('active', state.cursorMode === 'circle');
    document.getElementById('cursor-btn-basic')?.classList.toggle('active', state.cursorMode === 'basic');

    const keyInput = document.getElementById('aiApiKeyInput');
    if (keyInput && keyInput.value !== state.aiApiKey) {
        keyInput.value = state.aiApiKey;
    }
    const loginKeyInput = document.getElementById('loginApiKeyInput');
    if (loginKeyInput && loginKeyInput.value !== state.aiApiKey) {
        loginKeyInput.value = state.aiApiKey;
    }
}

function openSettingsModal() {
    updateSettingsUI();
    syncAiDetectionBadge(state.aiApiKey);
    document.getElementById('settings-modal')?.classList.add('active');
}

function closeSettingsModal() {
    document.getElementById('settings-modal')?.classList.remove('active');
}

function initSettings() {
    document.getElementById('openSettingsBtn')?.addEventListener('click', openSettingsModal);
    document.getElementById('closeSettingsBtn')?.addEventListener('click', closeSettingsModal);

    const modal = document.getElementById('settings-modal');
    modal?.addEventListener('click', (e) => {
        if (e.target === modal) closeSettingsModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal?.classList.contains('active')) {
            closeSettingsModal();
        }
    });

    document.querySelectorAll('[data-cursor-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.cursorMode = btn.dataset.cursorMode;
            updateSettingsUI();
        });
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

    document.getElementById('clearApiKeyBtn')?.addEventListener('click', () => {
        state.aiApiKey = '';
        localStorage.removeItem('pixels_ai_api_key');
        if (keyInput) keyInput.value = '';
        const loginKeyInput = document.getElementById('loginApiKeyInput');
        if (loginKeyInput) loginKeyInput.value = '';
        const statusDiv = document.getElementById('ai-test-status');
        if (statusDiv) statusDiv.textContent = '';
        syncAiDetectionBadge('');
    });

    document.getElementById('saveSettingsBtn')?.addEventListener('click', () => {
        const val = document.getElementById('aiApiKeyInput')?.value.trim() || '';
        state.aiApiKey = val;
        localStorage.setItem('pixels_cursor_mode', state.cursorMode);
        localStorage.setItem('pixels_ai_api_key', val);
        const loginKeyInput = document.getElementById('loginApiKeyInput');
        if (loginKeyInput) loginKeyInput.value = val;

        applyCursorMode();
        updateSettingsUI();
        syncAiDetectionBadge(val);
        closeSettingsModal();
    });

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
        case 'RECV_MSG': {
            const { eventType, payload, verified } = data;
            if (eventType === 'feed') receiveFeedPost(payload, false, Boolean(verified));
            else if (eventType === 'feed_react') receiveFeedReaction(payload);
            else if (eventType === 'feed_reply') receiveFeedReply(payload);
            else if (eventType === 'draw') remoteDraw(payload);
            else if (eventType === 'cursor') updateRemoteCursor(payload);
            else if (eventType === 'code_update') receiveCodeUpdate(payload);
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
