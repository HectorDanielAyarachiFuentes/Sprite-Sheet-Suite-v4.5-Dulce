// --- Módulo del Inspector de Frames, Línea de Tiempo y Editor Visual de Offsets ---
// Extraído de main.js para mejorar la modularidad y reducir el tamaño del orquestador.

import { DOM } from './1_dom.js';
import { AppState } from './2_appState.js';
import { HistoryManager } from './3_historyManager.js';
import { UIManager } from './4_uiManager.js';
import { AnimationManager } from './7_animationManager.js';
import { ZoomManager } from './zoomManager.js';

export const InspectorManager = {
    app: null,
    offsetEditorState: {
        isOpen: false,
        targetFrameId: null,
        tempOffset: { x: 0, y: 0 },
        isDragging: false,
        dragStartPos: { x: 0, y: 0 },
        initialOffset: { x: 0, y: 0 },
        canvasSize: { w: 0, h: 0 }
    },
    timelineEditorState: {
        isDragging: false,
        targetThumb: null,
        frameId: null,
        startY: 0,
        initialOffsetY: 0,
        minY: 0,
        maxY: 0,
        rangeY: 0,
    },

    init(app) {
        this.app = app;
        this.setupEventListeners();
    },

    setupEventListeners() {
        DOM.frameInspectorToolButton.addEventListener('click', () => this.openFrameInspector());
        DOM.closeInspectorButton.addEventListener('click', () => this.closeFrameInspector());
        DOM.alignGrid.addEventListener('click', (e) => {
            const button = e.target.closest('.align-btn');
            if (button && button.dataset.align) {
                this.alignFramesByOffset(button.dataset.align);
            }
        });
        DOM.unifySizeButton.addEventListener('click', () => this.unifyFrameSizes());
        DOM.inspectorAddAllButton.addEventListener('click', () => this.inspectorAddAllToClip());
        DOM.inspectorRemoveAllButton.addEventListener('click', () => this.inspectorRemoveAllFromClip());
        DOM.useRecommendedSizeBtn.addEventListener('click', () => {
            DOM.unifyWidthInput.value = DOM.useRecommendedSizeBtn.dataset.w;
            DOM.unifyHeightInput.value = DOM.useRecommendedSizeBtn.dataset.h;
        });

        document.querySelectorAll('.segmented-control').forEach(group => {
            group.addEventListener('click', (e) => {
                if (e.target.tagName === 'BUTTON') {
                    Array.from(group.children).forEach(btn => btn.classList.remove('active'));
                    e.target.classList.add('active');
                }
            });
        });

        const timelineContainer = DOM.inspectorTimelineContainer;
        DOM.timelineAlignBottomBtn.addEventListener('click', () => this.alignTimelineFramesBottom());

        timelineContainer.addEventListener('mousedown', (e) => {
            const thumb = e.target.closest('.timeline-thumb');
            if (thumb && !this.timelineEditorState.isDragging) {
                e.preventDefault();
                e.stopPropagation();
                const state = this.timelineEditorState;
                state.isDragging = true;
                state.targetThumb = thumb;
                state.frameId = thumb.dataset.frameId;
                state.startY = e.clientY;
                state.initialOffsetY = AppState.subFrameOffsets[state.frameId]?.y || 0;
                if (!AppState.subFrameOffsets[state.frameId]) {
                    AppState.subFrameOffsets[state.frameId] = { x: 0, y: state.initialOffsetY };
                }
            }
        });

        DOM.closeOffsetEditorModalBtn.addEventListener('click', () => this.closeOffsetEditor());
        DOM.cancelOffsetEditorBtn.addEventListener('click', () => this.closeOffsetEditor());
        DOM.saveOffsetEditorBtn.addEventListener('click', () => this.saveOffsetChanges());
        DOM.unifyFromEditorBtn.addEventListener('click', () => this.unifyFromEditor());

        [
            DOM.offsetEditorCanvasWidthInput,
            DOM.offsetEditorCanvasHeightInput,
            DOM.offsetEditorXInput,
            DOM.offsetEditorYInput
        ].forEach(input => {
            input.addEventListener('change', () => this.updateOffsetEditorFromInputs());
        });

        const offsetCanvas = DOM.offsetEditorCanvas;
        offsetCanvas.addEventListener('mousedown', (e) => {
            const state = this.offsetEditorState;
            if (!state.isOpen) return;

            state.isDragging = true;
            const rect = offsetCanvas.getBoundingClientRect();
            state.dragStartPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            state.initialOffset = { ...state.tempOffset };
        });

        document.addEventListener('mousemove', (e) => {
            const timelineState = this.timelineEditorState;
            if (timelineState.isDragging) {
                const dy = e.clientY - timelineState.startY;
                const scaleFactor = 0.5;
                const newOffsetY = timelineState.initialOffsetY + (dy * scaleFactor);

                const animFrames = AppState.getAnimationFrames();
                const frame = animFrames.find(f => f.id === timelineState.frameId);
                if (frame && animFrames.length > 0) {
                    const maxHeight = Math.max(...animFrames.map(f => f.rect.h));
                    const floorOffsetY = maxHeight - frame.rect.h;
                    const snapThreshold = 5;
                    let finalOffsetY = newOffsetY;

                    if (Math.abs(finalOffsetY - floorOffsetY) < snapThreshold) {
                        finalOffsetY = floorOffsetY;
                    }
                    if (finalOffsetY > floorOffsetY) {
                        finalOffsetY = floorOffsetY;
                    }

                    AppState.subFrameOffsets[timelineState.frameId].y = finalOffsetY;
                } else {
                    AppState.subFrameOffsets[timelineState.frameId].y = newOffsetY;
                }
                this.updateTimelineUI();
                AnimationManager.reset();
            }

            const offsetEditorState = this.offsetEditorState;
            if (offsetEditorState.isOpen && offsetEditorState.isDragging) {
                const rect = offsetCanvas.getBoundingClientRect();
                const currentPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
                const scale = (offsetEditorState.canvasSize.w > 0) ? (offsetCanvas.width / offsetEditorState.canvasSize.w) : 1;
                const dx = (currentPos.x - offsetEditorState.dragStartPos.x) / scale;
                const dy = (currentPos.y - offsetEditorState.dragStartPos.y) / scale;
                offsetEditorState.tempOffset.x = offsetEditorState.initialOffset.x + dx;
                offsetEditorState.tempOffset.y = offsetEditorState.initialOffset.y + dy;
                this.drawOffsetEditorCanvas();
                this.updateOffsetEditorInputs();
            }
        });

        document.addEventListener('mouseup', () => {
            if (this.timelineEditorState.isDragging) {
                this.timelineEditorState.isDragging = false;
                const finalOffsetY = AppState.subFrameOffsets[this.timelineEditorState.frameId]?.y || 0;
                AppState.subFrameOffsets[this.timelineEditorState.frameId].y = parseFloat(finalOffsetY.toFixed(1));
                HistoryManager.saveGlobalState();
            }
            if (this.offsetEditorState.isDragging) {
                this.offsetEditorState.isDragging = false;
                this.updateOffsetEditorInputs(true);
            }
        });
    },

    openFrameInspector() {
        const INSPECTOR_THUMB_SIZE = 100;
        const allFrames = AppState.getFlattenedFrames();
        if (allFrames.length === 0) {
            UIManager.showToast('No hay frames para inspeccionar. Crea algunos primero.', 'warning');
            return;
        }

        DOM.inspectorGrid.innerHTML = '';
        const activeClip = AppState.getActiveClip();

        const sizes = allFrames.map(f => `${f.rect.w}x${f.rect.h}`);
        const counts = sizes.reduce((acc, val) => {
            acc[val] = (acc[val] || 0) + 1;
            return acc;
        }, {});
        const mostCommonSize = Object.keys(counts).length > 0
            ? Object.keys(counts).reduce((a, b) => counts[a] > counts[b] ? a : b)
            : null;

        allFrames.forEach(frame => {
            const card = document.createElement('div');
            card.className = 'inspector-card';
            card.dataset.subFrameId = frame.id;

            const isInClip = activeClip?.frameIds.includes(frame.id);
            if (isInClip) card.classList.add('is-in-clip');

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'frame-selector-checkbox';
            checkbox.checked = !!isInClip;
            checkbox.title = 'Añadir/Quitar del clip activo';
            checkbox.addEventListener('change', () => {
                if (!activeClip) return;
                if (checkbox.checked) {
                    if (!activeClip.frameIds.includes(frame.id)) activeClip.frameIds.push(frame.id);
                } else {
                    activeClip.frameIds = activeClip.frameIds.filter(id => id !== frame.id);
                }
                card.classList.toggle('is-in-clip', checkbox.checked);
                this.app?.updateAll(true);
            });
            card.appendChild(checkbox);

            const cardActions = document.createElement('div');
            cardActions.className = 'card-actions';

            const editBtn = document.createElement('button');
            editBtn.className = 'edit-offset-btn';
            editBtn.textContent = '✏️';
            editBtn.title = 'Editar posición visualmente';
            editBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openOffsetEditor(frame.id);
            });
            cardActions.appendChild(editBtn);
            card.appendChild(cardActions);

            const canvasContainer = document.createElement('div');
            canvasContainer.className = 'canvas-container';

            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const scale = Math.min(INSPECTOR_THUMB_SIZE / frame.rect.w, INSPECTOR_THUMB_SIZE / frame.rect.h, 1);
            canvas.width = frame.rect.w * scale;
            canvas.height = frame.rect.h * scale;
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(DOM.imageDisplay, frame.rect.x, frame.rect.y, frame.rect.w, frame.rect.h, 0, 0, canvas.width, canvas.height);

            canvasContainer.appendChild(canvas);

            const dimensions = document.createElement('p');
            dimensions.className = 'dimensions';
            const currentSize = `${frame.rect.w}x${frame.rect.h}`;

            let htmlContent = currentSize;
            if (mostCommonSize && currentSize !== mostCommonSize) {
                dimensions.classList.add('mismatch');
                dimensions.title = `Difiere del tamaño más común (${mostCommonSize})`;
            }

            const offset = frame.offset;
            if (offset && (offset.x !== 0 || offset.y !== 0)) {
                const unifiedW = frame.rect.w + 2 * offset.x;
                const unifiedH = frame.rect.h + 2 * offset.y;
                if (unifiedW > 0 && unifiedH > 0) {
                    htmlContent += `<br><span class="unified-size-display">→ ${Math.round(unifiedW)}x${Math.round(unifiedH)}</span>`;
                }
            }
            dimensions.innerHTML = htmlContent;

            card.appendChild(canvasContainer);
            card.appendChild(dimensions);
            DOM.inspectorGrid.appendChild(card);

            canvasContainer.addEventListener('click', () => {
                const subFrameId = card.dataset.subFrameId;
                const parentFrameId = parseInt(subFrameId.split('_')[0], 10);

                if (frame && AppState.frames.some(f => f.id === parentFrameId)) {
                    AppState.selectedFrameId = parentFrameId;
                    AppState.selectedSubFrameId = subFrameId;
                    this.closeFrameInspector();
                    this.app?.updateAll(false);
                    ZoomManager.zoomToRect(frame.rect);
                }
            });
        });

        const canAlign = AppState.getActiveClip() && AppState.getAnimationFrames().length > 0;
        DOM.alignGrid.style.opacity = canAlign ? '1' : '0.5';
        DOM.alignGrid.style.pointerEvents = canAlign ? 'auto' : 'none';
        DOM.frameInspectorPanel.classList.remove('hidden');

        if (allFrames.length > 0) {
            const maxWidth = Math.max(...allFrames.map(f => f.rect.w));
            const maxHeight = Math.max(...allFrames.map(f => f.rect.h));
            DOM.recommendedSizeText.textContent = `${maxWidth} x ${maxHeight}px`;
            DOM.useRecommendedSizeBtn.dataset.w = maxWidth;
            DOM.useRecommendedSizeBtn.dataset.h = maxHeight;
            DOM.unifySizeRecommendation.style.display = 'flex';
        } else {
            DOM.unifySizeRecommendation.style.display = 'none';
        }

        const timelineContainer = DOM.inspectorTimelineContainer;
        const timelineEditor = timelineContainer.closest('.timeline-editor');
        const animFrames = AppState.getAnimationFrames();
        timelineContainer.innerHTML = '';

        if (animFrames.length > 0) {
            timelineEditor.style.display = 'block';
            const offsetsY = animFrames.map(f => f.offset.y);
            this.timelineEditorState.minY = Math.min(...offsetsY);
            this.timelineEditorState.maxY = Math.max(...offsetsY);
            const padding = (this.timelineEditorState.maxY - this.timelineEditorState.minY) * 0.2 || 20;
            this.timelineEditorState.minY -= padding;
            this.timelineEditorState.maxY += padding;
            this.timelineEditorState.rangeY = this.timelineEditorState.maxY - this.timelineEditorState.minY;

            animFrames.forEach(frame => {
                const track = document.createElement('div');
                track.className = 'timeline-track';

                const thumb = document.createElement('div');
                thumb.className = 'timeline-thumb';
                thumb.dataset.frameId = frame.id;

                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                const thumbW = 54;
                const thumbH = 54;
                const scale = Math.min(thumbW / frame.rect.w, thumbH / frame.rect.h, 1);
                canvas.width = frame.rect.w * scale;
                canvas.height = frame.rect.h * scale;
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(DOM.imageDisplay, frame.rect.x, frame.rect.y, frame.rect.w, frame.rect.h, 0, 0, canvas.width, canvas.height);

                const floorLine = document.createElement('div');
                floorLine.className = 'timeline-floor';

                thumb.appendChild(canvas);
                track.appendChild(thumb);
                track.appendChild(floorLine);
                timelineContainer.appendChild(track);
            });

            this.updateTimelineUI();
        } else {
            timelineEditor.style.display = 'none';
        }
    },

    updateTimelineUI() {
        const timelineContainer = DOM.inspectorTimelineContainer;
        const animFrames = AppState.getAnimationFrames();
        if (animFrames.length === 0) return;

        const { minY, rangeY } = this.timelineEditorState;
        const trackHeight = 120;
        const thumbHeight = 60;
        const availableTrack = trackHeight - thumbHeight;

        timelineContainer.querySelectorAll('.timeline-thumb').forEach(thumbEl => {
            const fId = thumbEl.dataset.frameId;
            const frameOffsetY = AppState.subFrameOffsets[fId]?.y || 0;
            const relativeY = frameOffsetY - minY;
            const topPercent = rangeY > 0 ? relativeY / rangeY : 0.5;
            thumbEl.style.top = `${topPercent * availableTrack}px`;
        });
    },

    closeFrameInspector() {
        DOM.frameInspectorPanel.classList.add('hidden');
    },

    openOffsetEditor(frameId) {
        const frame = AppState.getFlattenedFrames().find(f => f.id === frameId);
        if (!frame) {
            UIManager.showToast('No se encontró el frame para editar.', 'danger');
            return;
        }

        const state = this.offsetEditorState;
        state.isOpen = true;
        state.targetFrameId = frameId;
        state.initialOffset = { ...frame.offset };
        state.tempOffset = { ...frame.offset };

        const allFrames = AppState.getFlattenedFrames();
        const inputW = parseInt(DOM.unifyWidthInput.value, 10);
        const inputH = parseInt(DOM.unifyHeightInput.value, 10);
        const targetW = isNaN(inputW) || inputW <= 0 ? Math.max(...allFrames.map(f => f.rect.w)) : inputW;
        const targetH = isNaN(inputH) || inputH <= 0 ? Math.max(...allFrames.map(f => f.rect.h)) : inputH;
        state.canvasSize = { w: targetW, h: targetH };

        DOM.offsetEditorTitle.textContent = `Editar Posición: ${frame.name}`;
        DOM.offsetEditorModal.classList.remove('hidden');

        DOM.offsetEditorCanvasWidthInput.value = Math.round(state.canvasSize.w);
        DOM.offsetEditorCanvasHeightInput.value = Math.round(state.canvasSize.h);

        const canvas = DOM.offsetEditorCanvas;
        const maxCanvasDim = 400;
        const scale = Math.min(maxCanvasDim / state.canvasSize.w, maxCanvasDim / state.canvasSize.h);
        canvas.width = state.canvasSize.w * scale;
        canvas.height = state.canvasSize.h * scale;

        this.drawOffsetEditorCanvas();
        this.updateOffsetEditorInputs();
    },

    closeOffsetEditor() {
        this.offsetEditorState.isOpen = false;
        DOM.offsetEditorModal.classList.add('hidden');
    },

    drawOffsetEditorCanvas() {
        const state = this.offsetEditorState;
        if (!state.isOpen || !state.canvasSize.w || !state.canvasSize.h) return;

        const frame = AppState.getFlattenedFrames().find(f => f.id === state.targetFrameId);
        if (!frame) return;

        const canvas = DOM.offsetEditorCanvas;
        const ctx = canvas.getContext('2d');
        const scale = (state.canvasSize.w > 0) ? (canvas.width / state.canvasSize.w) : 1;

        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#444';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const { x, y, w, h } = frame.rect;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
            DOM.imageDisplay,
            x, y, w, h,
            state.tempOffset.x * scale, state.tempOffset.y * scale, w * scale, h * scale
        );

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 2]);
        ctx.strokeRect(0, 0, canvas.width, canvas.height);
        ctx.setLineDash([]);
    },

    updateOffsetEditorInputs(round = false) {
        const state = this.offsetEditorState;
        if (round) {
            state.tempOffset.x = parseFloat(state.tempOffset.x.toFixed(1));
            state.tempOffset.y = parseFloat(state.tempOffset.y.toFixed(1));
        }
        DOM.offsetEditorXInput.value = state.tempOffset.x;
        DOM.offsetEditorYInput.value = state.tempOffset.y;
    },

    updateOffsetEditorFromInputs() {
        const state = this.offsetEditorState;
        if (!state.isOpen) return;

        state.canvasSize.w = parseInt(DOM.offsetEditorCanvasWidthInput.value, 10) || 0;
        state.canvasSize.h = parseInt(DOM.offsetEditorCanvasHeightInput.value, 10) || 0;
        state.tempOffset.x = parseFloat(DOM.offsetEditorXInput.value) || 0;
        state.tempOffset.y = parseFloat(DOM.offsetEditorYInput.value) || 0;

        this.drawOffsetEditorCanvas();
    },

    saveOffsetChanges() {
        const state = this.offsetEditorState;
        if (!state.targetFrameId) return;

        AppState.subFrameOffsets[state.targetFrameId] = { ...state.tempOffset };
        HistoryManager.saveGlobalState();
        this.app?.updateAll(false);
        this.openFrameInspector();
        this.closeOffsetEditor();
        UIManager.showToast('Posición del frame actualizada.', 'success');
    },

    unifyFromEditor() {
        const state = this.offsetEditorState;
        if (!state.isOpen) return;

        DOM.unifyWidthInput.value = state.canvasSize.w;
        DOM.unifyHeightInput.value = state.canvasSize.h;

        this.closeOffsetEditor();
        this.unifyFrameSizes();
    },

    inspectorAddAllToClip() {
        const clip = AppState.getActiveClip();
        if (!clip) { UIManager.showToast('No hay un clip activo seleccionado.', 'warning'); return; }

        const allFrameIds = AppState.getFlattenedFrames().map(f => f.id);
        clip.frameIds = Array.from(new Set([...clip.frameIds, ...allFrameIds]));

        this.openFrameInspector();
        this.app?.updateAll(true);
        UIManager.showToast(`Todos los frames añadidos a "${clip.name}".`, 'success');
    },

    inspectorRemoveAllFromClip() {
        const clip = AppState.getActiveClip();
        if (!clip) { UIManager.showToast('No hay un clip activo seleccionado.', 'warning'); return; }
        clip.frameIds = [];
        this.openFrameInspector();
        this.app?.updateAll(true);
        UIManager.showToast(`Todos los frames quitados de "${clip.name}".`, 'success');
    },

    unifyFrameSizes() {
        const allFrames = AppState.getFlattenedFrames();
        if (allFrames.length === 0) {
            UIManager.showToast('No hay frames para unificar.', 'warning');
            return;
        }

        if (!confirm('Esto ajustará los offsets de TODOS los frames para que tengan un tamaño de lienzo consistente. Los offsets manuales existentes se sobrescribirán. Esta acción se puede deshacer (Ctrl+Z).\n\n¿Deseas continuar?')) {
            return;
        }

        const inputW = parseInt(DOM.unifyWidthInput.value, 10);
        const inputH = parseInt(DOM.unifyHeightInput.value, 10);
        const alignY = DOM.frameInspectorPanel.querySelector('#unify-align-y .active').dataset.align;
        const alignX = DOM.frameInspectorPanel.querySelector('#unify-align-x .active').dataset.align;

        const targetW = isNaN(inputW) || inputW <= 0 ? Math.max(...allFrames.map(f => f.rect.w)) : inputW;
        const targetH = isNaN(inputH) || inputH <= 0 ? Math.max(...allFrames.map(f => f.rect.h)) : inputH;

        allFrames.forEach(frame => {
            const { w, h } = frame.rect;
            const offsetX = alignX === 'left' ? 0 : alignX === 'right' ? targetW - w : (targetW - w) / 2;
            const offsetY = alignY === 'top' ? 0 : alignY === 'bottom' ? targetH - h : (targetH - h) / 2;
            AppState.subFrameOffsets[frame.id] = { x: offsetX, y: offsetY };
        });

        HistoryManager.saveGlobalState();
        this.app?.updateAll(false);
        this.closeFrameInspector();
        UIManager.showToast(`Tamaño de animación unificado a ${targetW}x${targetH}px (vía offsets).`, 'success');
    },

    alignFramesByOffset(alignMode = 'center') {
        const animFrames = AppState.getAnimationFrames();
        if (animFrames.length === 0) {
            UIManager.showToast('No hay frames en el clip activo para alinear.', 'warning');
            return;
        }

        const maxWidth = Math.max(...animFrames.map(f => f.rect.w));
        const maxHeight = Math.max(...animFrames.map(f => f.rect.h));

        animFrames.forEach(frame => {
            const { w, h } = frame.rect;
            const offsetX = alignMode.includes('left') ? 0 : alignMode.includes('right') ? maxWidth - w : (maxWidth - w) / 2;
            const offsetY = alignMode.includes('top') ? 0 : alignMode.includes('bottom') ? maxHeight - h : (maxHeight - h) / 2;
            AppState.subFrameOffsets[frame.id] = { x: offsetX, y: offsetY };
        });

        HistoryManager.saveGlobalState();
        this.app?.updateAll(false);
        this.openFrameInspector();
        UIManager.showToast(`Frames alineados (offset) a: ${alignMode}.`, 'success');
    },

    alignTimelineFramesBottom() {
        this.alignFramesByOffset('bottom-center');

        const animFrames = AppState.getAnimationFrames();
        if (animFrames.length > 0) {
            const offsetsY = animFrames.map(f => f.offset.y);
            this.timelineEditorState.minY = Math.min(...offsetsY);
            this.timelineEditorState.maxY = Math.max(...offsetsY);
            const padding = (this.timelineEditorState.maxY - this.timelineEditorState.minY) * 0.2 || 20;
            this.timelineEditorState.minY -= padding;
            this.timelineEditorState.maxY += padding;
            this.timelineEditorState.rangeY = this.timelineEditorState.maxY - this.timelineEditorState.minY;
        }
        this.updateTimelineUI();
    }
};
