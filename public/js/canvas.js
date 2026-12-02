import { state } from './state.js';
import { el, sanitizeColor } from './dom.js';
import { sendMeshEvent } from './network.js';

let canvasObj = null;
let ctx = null;
let isDrawing = false;
let lastNormX = 0;
let lastNormY = 0;
let lastCursorSentAt = 0;

function drawSegment(stroke) {
    if (!ctx || !canvasObj) return;
    const w = canvasObj.width;
    const h = canvasObj.height;
    ctx.beginPath();
    ctx.moveTo(stroke.x0 * w, stroke.y0 * h);
    ctx.lineTo(stroke.x1 * w, stroke.y1 * h);
    ctx.strokeStyle = sanitizeColor(stroke.color);
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
}

export function resizeCanvas() {
    if (!canvasObj || !ctx) return;
    const parent = canvasObj.parentElement;
    if (!parent) return;

    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (w <= 0 || h <= 0) return;

    canvasObj.width = w;
    canvasObj.height = h;
    ctx.clearRect(0, 0, w, h);

    for (const stroke of state.strokes) {
        drawSegment(stroke);
    }
}

export function clearCanvasLocal() {
    state.strokes = [];
    if (ctx && canvasObj) {
        ctx.clearRect(0, 0, canvasObj.width, canvasObj.height);
    }
}

export function remoteDraw(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.action === 'clear') {
        clearCanvasLocal();
        return;
    }

    const { x0, y0, x1, y1, color } = payload;
    if ([x0, y0, x1, y1].some((v) => typeof v !== 'number' || !Number.isFinite(v))) return;

    const stroke = {
        x0,
        y0,
        x1,
        y1,
        color: sanitizeColor(color)
    };
    state.strokes.push(stroke);
    drawSegment(stroke);
}

export function updateRemoteCursor(payload) {
    if (!payload || typeof payload.user !== 'string' || !payload.user) return;
    if (typeof payload.x !== 'number' || typeof payload.y !== 'number') return;
    if (!canvasObj) return;

    const w = canvasObj.width || canvasObj.parentElement?.clientWidth || 1;
    const h = canvasObj.height || canvasObj.parentElement?.clientHeight || 1;
    const px = Math.max(0, Math.min(1, payload.x)) * w;
    const py = Math.max(0, Math.min(1, payload.y)) * h;
    const color = sanitizeColor(payload.color);

    let entry = state.remoteCursors.get(payload.user);
    if (!entry) {
        const label = el('div', {
            className: 'multiplayer-name',
            style: { backgroundColor: color },
            textContent: payload.user
        });
        const node = el('div', { className: 'multiplayer-cursor' }, [label]);
        document.getElementById('canvas-view')?.appendChild(node);
        entry = { el: node, label, lastSeen: Date.now() };
        state.remoteCursors.set(payload.user, entry);
    }

    entry.lastSeen = Date.now();
    entry.el.style.transform = `translate(${px}px, ${py}px)`;
    entry.el.style.backgroundColor = color;
    entry.label.style.backgroundColor = color;
}

function getNormalizedCoords(e) {
    const rect = canvasObj.getBoundingClientRect();
    const w = Math.max(rect.width, 1);
    const h = Math.max(rect.height, 1);
    return {
        x: Math.max(0, Math.min(1, (e.clientX - rect.left) / w)),
        y: Math.max(0, Math.min(1, (e.clientY - rect.top) / h))
    };
}

export function updateBlackboardLockUI() {
    const isProf = state.role === 'professor';
    const locked = Boolean(state.classroomPolicy?.blackboardLocked);
    const lockIndicator = document.getElementById('blackboard-lock-indicator');
    const profLockBtn = document.getElementById('toggleBlackboardLockBtn');
    const readonlyBanner = document.getElementById('blackboard-readonly-banner');
    const toolbar = document.querySelector('#canvas-view .canvas-toolbar');

    if (lockIndicator) {
        lockIndicator.hidden = !locked;
    }

    if (profLockBtn) {
        profLockBtn.hidden = !isProf;
        profLockBtn.textContent = locked ? 'Unlock Drawing' : 'Lock Drawing';
        profLockBtn.classList.toggle('is-locked', locked);
    }

    const studentViewOnly = !isProf && locked;
    if (readonlyBanner) readonlyBanner.hidden = !studentViewOnly;
    if (toolbar) toolbar.hidden = studentViewOnly;
    if (canvasObj) {
        canvasObj.hidden = false;
        canvasObj.classList.toggle('view-only', studentViewOnly);
    }

    if (studentViewOnly) {
        isDrawing = false;
        document.body.classList.remove('drawing');
    }
    resizeCanvas();
}

export function initCanvas() {
    canvasObj = document.getElementById('syncCanvas');
    if (!canvasObj) return;
    ctx = canvasObj.getContext('2d');
    resizeCanvas();

    window.addEventListener('resize', resizeCanvas);

    canvasObj.addEventListener('pointerdown', (e) => {
        if (state.role !== 'professor' && state.classroomPolicy?.blackboardLocked) return;
        isDrawing = true;
        const { x, y } = getNormalizedCoords(e);
        lastNormX = x;
        lastNormY = y;
        document.body.classList.add('drawing');
    });

    canvasObj.addEventListener('pointermove', (e) => {
        if (state.role !== 'professor' && state.classroomPolicy?.blackboardLocked) return;
        const { x, y } = getNormalizedCoords(e);
        const now = Date.now();
        if (now - lastCursorSentAt >= 33) {
            lastCursorSentAt = now;
            sendMeshEvent('cursor', {
                user: state.username,
                x,
                y,
                color: state.currentColor
            });
        }

        if (!isDrawing) return;

        const stroke = {
            x0: lastNormX,
            y0: lastNormY,
            x1: x,
            y1: y,
            color: state.currentColor
        };
        state.strokes.push(stroke);
        drawSegment(stroke);
        sendMeshEvent('draw', stroke);

        lastNormX = x;
        lastNormY = y;
    });

    const stop = () => {
        isDrawing = false;
        document.body.classList.remove('drawing');
    };
    canvasObj.addEventListener('pointerup', stop);
    canvasObj.addEventListener('pointercancel', stop);
    canvasObj.addEventListener('pointerleave', stop);

    document.querySelectorAll('.tool-btn[data-draw-color]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const color = sanitizeColor(btn.dataset.drawColor);
            state.currentColor = color;
            document.documentElement.style.setProperty('--current-color', color);
            document.querySelectorAll('.tool-btn').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
        });
    });

    document.getElementById('clearCanvasBtn')?.addEventListener('click', () => {
        if (state.role !== 'professor' && state.classroomPolicy?.blackboardLocked) return;
        clearCanvasLocal();
        sendMeshEvent('draw', { action: 'clear' });
    });

    updateBlackboardLockUI();

    // Sweep stale remote cursors after 10s of inactivity
    setInterval(() => {
        const now = Date.now();
        for (const [user, entry] of state.remoteCursors.entries()) {
            if (now - entry.lastSeen > 10000) {
                entry.el?.remove();
                state.remoteCursors.delete(user);
            }
        }
    }, 5000);
}
