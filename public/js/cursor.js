import { state } from './state.js';

let cursorDot = null;
let cursorOutline = null;
let mouseX = 0;
let mouseY = 0;
let outlineX = 0;
let outlineY = 0;
let activeMagneticTarget = null;
let animRunning = false;

export function applyCursorMode() {
    if (state.cursorMode === 'basic') {
        document.body.classList.add('basic-cursor');
        document.body.classList.remove('text-hover');
    } else {
        document.body.classList.remove('basic-cursor');
    }
}

export function initCursor() {
    cursorDot = document.querySelector('.cursor-dot');
    cursorOutline = document.querySelector('.cursor-outline');
    mouseX = window.innerWidth / 2;
    mouseY = window.innerHeight / 2;
    outlineX = mouseX;
    outlineY = mouseY;

    applyCursorMode();

    window.addEventListener('mousemove', (e) => {
        if (state.cursorMode === 'basic') return;
        mouseX = e.clientX;
        mouseY = e.clientY;
        if (cursorDot) {
            cursorDot.style.opacity = '1';
            cursorDot.style.transform = `translate(${mouseX - 4}px, ${mouseY - 4}px)`;
        }
        if (cursorOutline) {
            cursorOutline.style.opacity = '1';
        }
        if (activeMagneticTarget) {
            const r = activeMagneticTarget.getBoundingClientRect();
            const dx = (e.clientX - r.left - r.width / 2) * 0.25;
            const dy = (e.clientY - r.top - r.height / 2) * 0.35;
            activeMagneticTarget.style.transform = `translate(${dx}px, ${dy}px) scale(1.04)`;
        }
    });

    // Delegated hover listeners (zero listener accumulation on re-renders)
    document.addEventListener('pointerover', (e) => {
        if (state.cursorMode === 'basic') return;
        const target = e.target;
        if (!(target instanceof Element)) return;

        if (target.closest('.text-input')) {
            document.body.classList.add('text-hover');
        }
        if (target.closest('.hover-target') && cursorOutline) {
            cursorOutline.style.width = '60px';
            cursorOutline.style.height = '60px';
            cursorOutline.style.backgroundColor = 'rgba(0, 217, 146, 0.12)';
            cursorOutline.style.borderColor = 'transparent';
        }
        const mag = target.closest('.magnetic-btn');
        if (mag) {
            activeMagneticTarget = mag;
        }
    });

    document.addEventListener('pointerout', (e) => {
        if (state.cursorMode === 'basic') return;
        const target = e.target;
        if (!(target instanceof Element)) return;

        if (target.closest('.text-input')) {
            document.body.classList.remove('text-hover');
        }
        if (target.closest('.hover-target') && cursorOutline) {
            cursorOutline.style.width = '40px';
            cursorOutline.style.height = '40px';
            cursorOutline.style.backgroundColor = 'transparent';
            cursorOutline.style.borderColor = 'var(--text-color)';
        }
        const mag = target.closest('.magnetic-btn');
        if (mag && mag === activeMagneticTarget) {
            mag.style.transform = '';
            activeMagneticTarget = null;
        }
    });

    if (!animRunning) {
        animRunning = true;
        const animate = () => {
            if (state.cursorMode !== 'basic' && cursorOutline) {
                outlineX += (mouseX - outlineX) * 0.15;
                outlineY += (mouseY - outlineY) * 0.15;
                cursorOutline.style.transform = `translate(${outlineX - 20}px, ${outlineY - 20}px)`;
            }
            requestAnimationFrame(animate);
        };
        requestAnimationFrame(animate);
    }
}
