import { state, resetSessionState } from './state.js';
import { initCursor, applyCursorMode } from './cursor.js';
import {
    connectLocalBackend,
    sendLocal,
    renderDiscoveredLans,
    updateNodeStatus
} from './network.js';
import { initChat, receiveChatMessage, renderActiveChannel } from './chat.js';
import { initFeed, receiveFeedPost, renderFeedReset } from './feed.js';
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
import { initAiAssistant } from './aiAssistant.js';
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

function setLoginTab(tabId, btn) {
    document.querySelectorAll('.login-tab').forEach((el) => el.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.login-tab-content').forEach((el) => el.classList.remove('active'));
    document.getElementById(tabId)?.classList.add('active');
    if (tabId === 'host-tab') {
        const roleInput = document.getElementById('roleInput');
        if (roleInput) roleInput.value = 'professor';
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
        renderActiveChannel();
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
    document.getElementById('slm-btn-ollama')?.classList.toggle('active', state.slmMode === 'ollama');
    document.getElementById('slm-btn-offline')?.classList.toggle('active', state.slmMode === 'offline');

    const ollamaGroup = document.getElementById('ollama-settings-group');
    if (ollamaGroup) ollamaGroup.style.display = state.slmMode === 'ollama' ? 'flex' : 'none';

    const hostInput = document.getElementById('ollamaHostInput');
    if (hostInput) hostInput.value = state.ollamaHost;

    const modelInput = document.getElementById('ollamaModelInput');
    if (modelInput) modelInput.value = state.ollamaModel;

    const aiLabel = document.getElementById('ai-mode-label');
    if (aiLabel) {
        aiLabel.textContent = state.slmMode === 'ollama'
            ? `Mode: Ollama (${state.ollamaModel})`
            : 'Mode: Built-in Offline SLM';
    }
}

function openSettingsModal() {
    updateSettingsUI();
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

    document.querySelectorAll('[data-slm-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.slmMode = btn.dataset.slmMode;
            updateSettingsUI();
        });
    });

    document.getElementById('saveSettingsBtn')?.addEventListener('click', () => {
        const hostVal = document.getElementById('ollamaHostInput')?.value.trim() || 'http://localhost:11434';
        const modelVal = document.getElementById('ollamaModelInput')?.value.trim() || 'qwen2.5-coder:latest';
        state.ollamaHost = hostVal;
        state.ollamaModel = modelVal;

        localStorage.setItem('pixels_cursor_mode', state.cursorMode);
        localStorage.setItem('pixels_slm_mode', state.slmMode);
        localStorage.setItem('pixels_ollama_host', state.ollamaHost);
        localStorage.setItem('pixels_ollama_model', state.ollamaModel);

        applyCursorMode();
        updateSettingsUI();
        closeSettingsModal();
    });

    document.getElementById('testOllamaBtn')?.addEventListener('click', async () => {
        const statusDiv = document.getElementById('ollama-test-status');
        if (!statusDiv) return;
        statusDiv.textContent = 'Testing Ollama connection...';
        statusDiv.style.color = 'var(--text-color)';

        const host = document.getElementById('ollamaHostInput')?.value.trim();
        const model = document.getElementById('ollamaModelInput')?.value.trim();

        try {
            const res = await fetch('/api/ollama/generate', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Pixels-Token': state.sessionToken
                },
                body: JSON.stringify({ host, model, prompt: 'Reply with OK.' })
            });
            const data = await res.json();
            clear(statusDiv);
            if (!res.ok || data.error) {
                statusDiv.appendChild(createIcon('alert', 14));
                statusDiv.appendChild(document.createTextNode(` ${data.error || res.statusText}`));
                statusDiv.style.color = '#b91c1c';
            } else {
                statusDiv.appendChild(createIcon('check', 14));
                statusDiv.appendChild(document.createTextNode(` Connected to Ollama (${model})!`));
                statusDiv.style.color = '#15803d';
            }
        } catch (err) {
            clear(statusDiv);
            statusDiv.appendChild(createIcon('alert', 14));
            statusDiv.appendChild(document.createTextNode(` Connection failed: ${err.message}`));
            statusDiv.style.color = '#b91c1c';
        }
    });

    updateSettingsUI();
}

function handleBackendMessage(data) {
    if (!data || typeof data !== 'object') return;
    switch (data.type) {
        case 'STATUS':
            updateNodeStatus(data.payload);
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
        case 'RECV_MSG': {
            const { eventType, payload } = data;
            if (eventType === 'chat') receiveChatMessage(payload, false);
            else if (eventType === 'feed') receiveFeedPost(payload, false);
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
            showLoginError('Please enter your Handle first.');
            return;
        }
        if (!lanName) {
            showLoginError('Please enter a LAN Server Name.');
            return;
        }

        showLoginError('');
        state.username = handle;
        state.role = 'professor';
        const roleInput = document.getElementById('roleInput');
        if (roleInput) roleInput.value = 'professor';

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
    initChat();
    initFeed();
    initCodeLab();
    initCanvas();
    initFederatedLab();
    initResearchLab();
    initAiAssistant();
    connectLocalBackend(handleBackendMessage);
}

document.addEventListener('DOMContentLoaded', bootstrap);
