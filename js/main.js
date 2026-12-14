// --- Archivo Principal de la Aplicación (main.js) ---
// Importa todos los módulos, los inicializa y coordina las actualizaciones globales.

import { DOM } from './1_dom.js';
import { AppState } from './2_appState.js';
import { HistoryManager } from './3_historyManager.js';
import { UIManager } from './4_uiManager.js';
import { CanvasView } from './5_canvasView.js';
import { InteractionController } from './6_interactionController.js';
import { AnimationManager } from './7_animationManager.js';
import { ExportManager } from './8_exportManager.js';
import { SessionManager } from './9_sessionManager.js';
import { detectSpritesFromImage } from './spriteDetection.js';
import { openTutorial } from './tutorial.js';
import { ZoomManager } from './zoomManager.js';
import { ImageProcessor } from './imageProcessor.js';
import { InspectorManager } from './inspectorManager.js';
import { FrameInterpolator } from './frameInterpolator.js';

const LOCK_SVG_UNLOCKED = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" fill-opacity="0.12"/><path d="M8 11V7a4 4 0 0 1 7.75-1.5"/><circle cx="12" cy="16" r="1.4" fill="currentColor" stroke="none"/></svg>`;
const LOCK_SVG_LOCKED = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" fill-opacity="0.2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16" r="1.4" fill="currentColor" stroke="none"/></svg>`;

export const App = {
    isReloadingFromStorage: false,
    isModifyingImage: false,
    isPixelEraserStroke: false,
    isSilentImageCommit: false,
    modificationMessage: null,
    activeToolPopup: null,

    get offsetEditorState() { return InspectorManager.offsetEditorState; },
    get timelineEditorState() { return InspectorManager.timelineEditorState; },

    init() {
        console.log('Aplicación Sprite Sheet iniciada.');
        window.App = this;
        this.setupEventListeners();

        HistoryManager.setOnChangeCallback((needsRedraw) => {
            if (needsRedraw) this.updateAll(false);
            SessionManager.saveCurrent(false);
        });

        UIManager.setControlsEnabled(false);
        InteractionController.init(this);
        InspectorManager.init(this);
        FrameInterpolator.init(this);
        AnimationManager.init();
        ExportManager.init();
        SessionManager.init();
        this.updateWelcomeSessionButton();
    },

    updateAll(saveState = false) {
        if (saveState) {
            HistoryManager.saveGlobalState();
        }
        CanvasView.drawAll();
        UIManager.updateAll();
        AnimationManager.reset();
    },

    showWelcomeScreen() {
        DOM.welcomeScreen.style.display = 'flex';
        DOM.appContainer.style.visibility = 'hidden';
        document.body.classList.remove('app-loaded');
        DOM.dropZone.classList.remove('loading', 'dragover');
        const fi = document.getElementById('file-loading-indicator');
        if (fi) fi.classList.add('hidden');
        this.updateWelcomeSessionButton();
    },

    updateWelcomeSessionButton() {
        const resumeBtn = document.getElementById('resume-session-button');
        if (!resumeBtn) return;
        const hasLoadedImage = Boolean(DOM.imageDisplay.src && DOM.imageDisplay.naturalWidth > 0);
        const hasSavedSession = Boolean(localStorage.getItem('spriteSheetLastSession'));
        resumeBtn.classList.toggle('hidden', !hasLoadedImage && !hasSavedSession);
    },

    setupEventListeners() {
        DOM.changeImageButton.addEventListener('click', () => this.showWelcomeScreen());
        if (DOM.closeTabBtn) {
            DOM.closeTabBtn.addEventListener('click', () => this.showWelcomeScreen());
        }

        const resumeBtn = document.getElementById('resume-session-button');
        if (resumeBtn) {
            resumeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (DOM.imageDisplay.src && DOM.imageDisplay.naturalWidth > 0) {
                    DOM.welcomeScreen.style.display = 'none';
                    DOM.appContainer.style.visibility = 'visible';
                    document.body.classList.add('app-loaded');
                } else {
                    SessionManager.loadLast();
                }
            });
        }

        DOM.imageDisplay.onload = () => {
            const wasModifying = this.isModifyingImage;
            const wasPixelEraserStroke = this.isPixelEraserStroke;
            const wasSilentCommit = this.isSilentImageCommit;
            const wasReloading = this.isReloadingFromStorage;

            UIManager.hideLoader();
            DOM.welcomeScreen.style.display = 'none';
            DOM.appContainer.style.visibility = 'visible';
            document.body.classList.add('app-loaded');

            const { naturalWidth: w, naturalHeight: h } = DOM.imageDisplay;
            DOM.canvas.width = w;
            DOM.canvas.height = h;
            DOM.imageDimensionsP.innerHTML = `<strong>${AppState.currentFileName}:</strong> ${w}px &times; ${h}px`;

            if (wasModifying) {
                this.isModifyingImage = false;
                this.isPixelEraserStroke = false;
                this.isSilentImageCommit = false;

                if (wasPixelEraserStroke) {
                    CanvasView.drawAll();
                    return;
                }

                if (wasSilentCommit) {
                    this.updateAll(true);
                    SessionManager.addToHistory();
                    return;
                }

                this.updateAll(true);
                SessionManager.addToHistory();
                if (!DOM.frameInspectorPanel.classList.contains('hidden')) {
                    InspectorManager.openFrameInspector();
                }
                const message = this.modificationMessage || 'Imagen modificada con éxito.';
                if (this.modificationMessage && this.modificationMessage.includes('recortada')) {
                    if (confirm('Hoja de sprites optimizada. ¿Deseas descargar todos los formatos de exportación ahora (ZIP, GIF, Código, JSON)?')) {
                        ExportManager.exportAllFormats();
                    }
                }
                UIManager.showToast(message, 'success');
                this.modificationMessage = null;
            } else if (!wasReloading) {
                HistoryManager.reset();
                this.clearAll(true);
                SessionManager.addToHistory();
                ZoomManager.fit();
                UIManager.setControlsEnabled(true);
                this.updateAll(false);
            } else {
                this.isReloadingFromStorage = false;
                ZoomManager.apply();
                UIManager.setControlsEnabled(true);
                this.updateAll(false);
            }

            if (!wasReloading && !wasModifying && !localStorage.getItem('hideTutorial')) {
                openTutorial();
            }
        };

        DOM.projectHistoryList.addEventListener('click', (e) => {
            const li = e.target.closest('li');
            if (!li || li.classList.contains('no-projects')) return;
            const id = li.dataset.historyId;

            if (e.target.classList.contains('delete-history-btn')) {
                e.stopPropagation();
                if (confirm('¿Estás seguro de que quieres eliminar este proyecto del historial?')) {
                    SessionManager.deleteHistoryItem(id);
                    UIManager.showToast('Proyecto eliminado del historial.', 'info');
                }
            } else {
                const savedState = localStorage.getItem(`history_${id}`);
                if (savedState) this.loadProjectState(JSON.parse(savedState));
                else UIManager.showToast('No se pudo cargar el proyecto.', 'danger');
            }
        });

        window.addEventListener('loadProjectState', (e) => {
            this.loadProjectState(e.detail);
        });

        DOM.dropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.currentTarget.classList.add('dragover');
        });
        DOM.dropZone.addEventListener('dragleave', (e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
                e.currentTarget.classList.remove('dragover');
            }
        });
        DOM.dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            e.currentTarget.classList.remove('dragover');
            if (e.dataTransfer.files.length) this.handleFile(e.dataTransfer.files[0]);
        });

        const imageLoaderLabel = document.getElementById('image-loader-label');
        if (imageLoaderLabel) {
            imageLoaderLabel.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    DOM.imageLoader.click();
                }
            });
        }

        DOM.imageLoader.addEventListener('change', (e) => {
            if (e.target.files.length) this.handleFile(e.target.files[0]);
            e.target.value = '';
        });

        // Pegado directo desde portapapeles en pantalla de bienvenida
        document.addEventListener('paste', (e) => {
            if (DOM.welcomeScreen.style.display === 'none') return;
            const items = e.clipboardData?.items;
            if (!items) return;
            for (const item of items) {
                if (item.type.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (file) {
                        this.handleFile(file);
                        break;
                    }
                }
            }
        });

        // Botones de hojas de sprite de ejemplo en bienvenida
        document.querySelectorAll('.sample-chip[data-sample-src]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.loadSampleSheet(btn.dataset.sampleSrc, btn.dataset.sampleName || 'sample.png');
            });
        });

        // Scroll, resize y zoom con rueda en el área de edición
        DOM.editorArea.addEventListener('scroll', () => CanvasView.drawRulers());
        window.addEventListener('resize', () => CanvasView.drawRulers());
        DOM.editorArea.addEventListener('wheel', (e) => {
            if (!DOM.imageDisplay.src || !DOM.imageDisplay.complete) return;
            if (e.shiftKey) return; // Permitir scroll horizontal con Shift+Rueda
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
            ZoomManager.zoomAt(AppState.zoomLevel * factor, e.clientX, e.clientY);
        }, { passive: false });

        DOM.selectToolButton.addEventListener('click', () => this.setActiveTool('select'));
        DOM.createFrameToolButton.addEventListener('click', () => this.setActiveTool('create'));
        DOM.eraserToolButton.addEventListener('click', () => this.setActiveTool('eraser'));
        DOM.pixelEraserToolButton.addEventListener('click', () => {
            this.setActiveTool('pixelEraser');
            this.togglePixelEraserPopup();
        });
        DOM.pixelEraserSizeInput.addEventListener('input', (e) => {
            AppState.pixelEraserSize = parseInt(e.target.value, 10);
            DOM.pixelEraserSizeValue.textContent = `${AppState.pixelEraserSize}px`;
        });
        DOM.removeBgToolButton.addEventListener('click', () => this.toggleRemoveBgPopup());
        DOM.applyRemoveBgButton.addEventListener('click', () => this.removeBackground());
        DOM.trimSpritesheetButton.addEventListener('click', () => this.trimSpritesheet());

        DOM.autoDetectButton.addEventListener('click', () => this.detectSprites());
        DOM.autoDetectToolButton.addEventListener('click', () => this.detectSprites());
        DOM.generateGridButton.addEventListener('click', () => this.generateByGrid());
        DOM.generateBySizeButton.addEventListener('click', () => this.generateBySize());
        DOM.guessGridButton.addEventListener('click', () => this.guessGrid());
        DOM.zoomInButton.addEventListener('click', () => ZoomManager.zoomIn());
        DOM.zoomOutButton.addEventListener('click', () => ZoomManager.zoomOut());
        DOM.zoomFitButton.addEventListener('click', () => ZoomManager.fit());
        DOM.undoButton.addEventListener('click', () => HistoryManager.undo());
        DOM.redoButton.addEventListener('click', () => HistoryManager.redo());

        DOM.snapToGridCheckbox.addEventListener('change', (e) => {
            AppState.isSnapToGridEnabled = e.target.checked;
            CanvasView.drawAll();
        });
        DOM.gridSizeInput.addEventListener('change', (e) => {
            const size = parseInt(e.target.value, 10);
            if (size > 0) {
                AppState.gridSize = size;
                if (AppState.isSnapToGridEnabled) CanvasView.drawAll();
            }
        });

        [DOM.subframeOffsetXInput, DOM.subframeOffsetYInput].forEach(input => {
            input.addEventListener('change', () => {
                const subFrameId = AppState.selectedSubFrameId;
                if (!subFrameId) return;

                const newOffsetX = parseFloat(DOM.subframeOffsetXInput.value) || 0;
                const newOffsetY = parseFloat(DOM.subframeOffsetYInput.value) || 0;

                AppState.subFrameOffsets[subFrameId] = { x: newOffsetX, y: newOffsetY };
                SessionManager.saveCurrent();
                this.updateAll(false);
            });
        });

        DOM.newClipButton.addEventListener('click', () => {
            const newName = prompt('Nombre del nuevo clip:', `Clip ${AppState.clips.length + 1}`);
            if (newName) {
                this.createNewClip(newName);
                this.updateAll(false);
                UIManager.showToast(`Clip "${newName}" creado.`, 'success');
            }
        });

        DOM.renameClipButton.addEventListener('click', () => this.renameClip());
        DOM.deleteClipButton.addEventListener('click', () => this.deleteClip());
        DOM.clipsSelect.addEventListener('change', (e) => {
            AppState.activeClipId = parseInt(e.target.value, 10);
            this.updateAll(false);
        });
        DOM.selectAllFramesButton.addEventListener('click', () => {
            const clip = AppState.getActiveClip();
            if (clip) {
                clip.frameIds = AppState.getFlattenedFrames().map(f => f.id);
                this.updateAll(false);
                SessionManager.saveCurrent();
                UIManager.showToast(`Todos los frames añadidos a "${clip.name}".`, 'info');
            }
        });
        DOM.deselectAllFramesButton.addEventListener('click', () => {
            const clip = AppState.getActiveClip();
            if (clip) {
                clip.frameIds = [];
                this.updateAll(false);
                SessionManager.saveCurrent();
                UIManager.showToast(`Todos los frames quitados de "${clip.name}".`, 'info');
            }
        });
        DOM.framesList.addEventListener('change', (e) => {
            if (e.target.matches('[data-frame-id]')) {
                const clip = AppState.getActiveClip();
                if (!clip) return;
                const id = e.target.dataset.frameId;
                if (e.target.checked) {
                    if (!clip.frameIds.includes(id)) clip.frameIds.push(id);
                } else {
                    clip.frameIds = clip.frameIds.filter(fid => fid !== id);
                }
                this.updateAll(false);
                SessionManager.saveCurrent();
            }
        });
        DOM.clearButton.addEventListener('click', () => { if (confirm('¿Seguro?')) this.clearAll(false); });
        DOM.lockFramesButton.addEventListener('click', () => this.toggleLock());
        DOM.fullscreenButton.addEventListener('click', () => this.toggleFullscreen());
    },

    loadProjectState(state) {
        this.isReloadingFromStorage = true;
        AppState.currentFileName = state.fileName;
        AppState.frames = state.frames;
        AppState.clips = state.clips;
        AppState.activeClipId = state.activeClipId;
        AppState.subFrameOffsets = state.subFrameOffsets || {};
        AppState.selectedSlice = null;
        HistoryManager.setHistoryState(state);
        DOM.imageDisplay.src = state.imageSrc;
        UIManager.showToast(`Proyecto "${state.fileName}" cargado.`, 'success');
    },

    async loadSampleSheet(url, fileName) {
        const fileIndicator = document.getElementById('file-loading-indicator');
        DOM.dropZone.classList.add('loading');
        if (fileIndicator) fileIndicator.classList.remove('hidden');

        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            const file = new File([blob], fileName, { type: blob.type || 'image/png' });
            this.handleFile(file);
        } catch (error) {
            console.warn('No se pudo cargar el ejemplo:', error);
            DOM.dropZone.classList.remove('loading');
            if (fileIndicator) fileIndicator.classList.add('hidden');
            UIManager.showToast('Inicia un servidor local (ej. npx serve .) para cargar los ejemplos.', 'warning');
        }
    },

    handleFile(file) {
        if (!file || !file.type.startsWith('image/')) return;
        AppState.currentFileName = file.name || 'spritesheet.png';

        const fileIndicator = document.getElementById('file-loading-indicator');
        DOM.dropZone.classList.add('loading');
        if (fileIndicator) fileIndicator.classList.remove('hidden');

        const reader = new FileReader();
        reader.onload = (e) => {
            this.isReloadingFromStorage = false;
            DOM.imageDisplay.src = e.target.result;
        };
        reader.onerror = () => {
            DOM.dropZone.classList.remove('loading');
            if (fileIndicator) fileIndicator.classList.add('hidden');
        };
        reader.readAsDataURL(file);
    },

    setActiveTool(toolName) {
        AppState.activeTool = toolName;
        document.querySelectorAll('.left-toolbar .tool-btn').forEach(btn => btn.classList.remove('active'));
        const activeBtn = document.getElementById(`${toolName}-tool-button`);
        if (activeBtn) activeBtn.classList.add('active');
        DOM.canvas.classList.toggle('cursor-eraser', toolName === 'eraser');
        DOM.canvas.classList.toggle('cursor-pixel-eraser', toolName === 'pixelEraser');
        if (toolName !== 'pixelEraser') this.hideActivePopup();
    },

    clearAll(isInitial = false) {
        AppState.frames = [];
        AppState.clips = [];
        AppState.activeClipId = null;
        AppState.selectedFrameId = null;
        AppState.selectedSubFrameId = null;
        AppState.subFrameOffsets = {};
        AppState.selectedSlice = null;
        if (!isInitial) this.updateAll(true);
    },

    addNewFrame(rect) {
        const newId = AppState.frames.length > 0 ? Math.max(...AppState.frames.map(f => f.id)) + 1 : 0;
        AppState.frames.push({ id: newId, name: `frame_${newId}`, rect, type: 'simple' });
        AppState.selectedFrameId = newId;
    },

    deleteFrame(frameId) {
        const frameToDelete = AppState.frames.find(f => f.id === frameId);
        if (!frameToDelete) return;
        const subFrameIdsBefore = AppState.getFlattenedFrames().map(f => f.id);
        AppState.frames = AppState.frames.filter(f => f.id !== frameId);
        if (AppState.selectedFrameId === frameId) {
            AppState.selectedFrameId = null;
            AppState.selectedSlice = null;
        }
        const subFrameIdsAfter = new Set(AppState.getFlattenedFrames().map(f => f.id));
        const idsToRemove = subFrameIdsBefore.filter(id => !subFrameIdsAfter.has(id));
        if (idsToRemove.length > 0) {
            AppState.clips.forEach(clip => {
                clip.frameIds = clip.frameIds.filter(id => !idsToRemove.includes(id));
            });
        }
        this.updateAll(true);
        UIManager.showToast(`Frame ${frameToDelete.name} eliminado.`, 'success');
    },

    createNewClip(name) {
        if (!name) return;
        const newClip = { id: Date.now(), name, frameIds: [] };
        AppState.clips.push(newClip);
        AppState.activeClipId = newClip.id;
        SessionManager.saveCurrent();
    },

    renameClip() {
        const clip = AppState.getActiveClip();
        if (clip) {
            const newName = prompt('Nuevo nombre:', clip.name);
            if (newName) {
                clip.name = newName;
                this.updateAll(false);
                SessionManager.saveCurrent();
                UIManager.showToast(`Clip renombrado a "${newName}".`, 'success');
            }
        }
    },

    deleteClip() {
        if (AppState.clips.length <= 1) {
            UIManager.showToast('No puedes eliminar el último clip.', 'warning');
            return;
        }
        if (confirm(`¿Eliminar el clip "${AppState.getActiveClip().name}"?`)) {
            AppState.clips = AppState.clips.filter(c => c.id !== AppState.activeClipId);
            AppState.activeClipId = AppState.clips[0]?.id || null;
            this.updateAll(false);
            SessionManager.saveCurrent();
        }
    },

    toggleLock() {
        AppState.isLocked = !AppState.isLocked;
        DOM.lockFramesButton.innerHTML = AppState.isLocked ? LOCK_SVG_LOCKED : LOCK_SVG_UNLOCKED;
        DOM.lockFramesButton.classList.toggle('locked', AppState.isLocked);
        DOM.lockFramesButton.setAttribute('aria-pressed', String(AppState.isLocked));
        UIManager.showToast(AppState.isLocked ? 'Frames bloqueados' : 'Frames desbloqueados', 'primary');
        CanvasView.drawAll();
    },

    openToolPopup(popup, anchorButton) {
        if (this.activeToolPopup === popup) {
            this.hideActivePopup();
            return;
        }
        this.hideActivePopup();
        const buttonRect = anchorButton.getBoundingClientRect();
        const margin = 10;
        const popupHeight = popup.offsetHeight;
        const windowHeight = window.innerHeight;
        let topPos = buttonRect.top;
        if (topPos + popupHeight + margin > windowHeight) {
            topPos = windowHeight - popupHeight - margin;
        }
        topPos = Math.max(margin, topPos);
        popup.style.top = `${topPos}px`;
        popup.style.left = `${buttonRect.right + margin}px`;
        popup.classList.remove('hidden');
        this.activeToolPopup = popup;
    },

    toggleRemoveBgPopup() {
        this.openToolPopup(DOM.removeBgPopup, DOM.removeBgToolButton);
    },

    togglePixelEraserPopup() {
        this.openToolPopup(DOM.pixelEraserPopup, DOM.pixelEraserToolButton);
    },

    hideActivePopup() {
        if (this.activeToolPopup) {
            this.activeToolPopup.classList.add('hidden');
            this.activeToolPopup = null;
        }
    },

    removeBackground() { return ImageProcessor.removeBackground(this); },
    trimSpritesheet() { return ImageProcessor.trimSpritesheet(this); },

    openFrameInspector() { return InspectorManager.openFrameInspector(); },
    closeFrameInspector() { return InspectorManager.closeFrameInspector(); },
    updateTimelineUI() { return InspectorManager.updateTimelineUI(); },
    alignTimelineFramesBottom() { return InspectorManager.alignTimelineFramesBottom(); },
    openOffsetEditor(frameId) { return InspectorManager.openOffsetEditor(frameId); },
    closeOffsetEditor() { return InspectorManager.closeOffsetEditor(); },
    drawOffsetEditorCanvas() { return InspectorManager.drawOffsetEditorCanvas(); },
    updateOffsetEditorInputs(round = false) { return InspectorManager.updateOffsetEditorInputs(round); },
    updateOffsetEditorFromInputs() { return InspectorManager.updateOffsetEditorFromInputs(); },
    saveOffsetChanges() { return InspectorManager.saveOffsetChanges(); },
    unifyFromEditor() { return InspectorManager.unifyFromEditor(); },
    inspectorAddAllToClip() { return InspectorManager.inspectorAddAllToClip(); },
    inspectorRemoveAllFromClip() { return InspectorManager.inspectorRemoveAllFromClip(); },
    unifyFrameSizes() { return InspectorManager.unifyFrameSizes(); },
    alignFramesByOffset(alignMode = 'center') { return InspectorManager.alignFramesByOffset(alignMode); },
    openFrameInterpolator() { return FrameInterpolator.openModal(); },

    toggleFullscreen() {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(err => {
                alert(`Error al intentar entrar en pantalla completa: ${err.message} (${err.name})`);
            });
        } else {
            document.exitFullscreen();
        }
    },

    generateByGrid() {
        if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames primero (L)', 'warning'); return; }
        if (AppState.frames.length > 0 && !confirm('Esto borrará los frames existentes. ¿Continuar?')) return;
        const r = parseInt(DOM.rowsInput.value, 10);
        const c = parseInt(DOM.colsInput.value, 10);
        if (isNaN(r) || isNaN(c) || r < 1 || c < 1) {
            UIManager.showToast('Filas y Columnas deben ser números positivos.', 'warning');
            return;
        }
        const w = DOM.canvas.width / c;
        const h = DOM.canvas.height / r;
        const newFrame = { id: 0, name: 'grid_group', rect: { x: 0, y: 0, w: DOM.canvas.width, h: DOM.canvas.height }, type: 'group', vSlices: [], hSlices: [] };
        for (let i = 1; i < c; i++) newFrame.vSlices.push({ id: Date.now() + i, globalX: i * w, rowOverrides: {} });
        for (let i = 1; i < r; i++) newFrame.hSlices.push(i * h);
        AppState.frames = [newFrame];
        AppState.clips = [];
        AppState.activeClipId = null;
        this.updateAll(true);
        UIManager.showToast('Parrilla generada con éxito.', 'success');
    },

    generateBySize() {
        if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames primero (L)', 'warning'); return; }
        if (AppState.frames.length > 0 && !confirm('Esto borrará los frames existentes. ¿Continuar?')) return;
        const w = parseInt(DOM.cellWInput.value, 10);
        const h = parseInt(DOM.cellHInput.value, 10);
        if (isNaN(w) || isNaN(h) || w < 1 || h < 1) {
            UIManager.showToast('Ancho y Alto deben ser números positivos.', 'warning');
            return;
        }
        const newFrame = { id: 0, name: 'sized_group', rect: { x: 0, y: 0, w: DOM.canvas.width, h: DOM.canvas.height }, type: 'group', vSlices: [], hSlices: [] };
        for (let x = w; x < DOM.canvas.width; x += w) newFrame.vSlices.push({ id: Date.now() + x, globalX: x, rowOverrides: {} });
        for (let y = h; y < DOM.canvas.height; y += h) newFrame.hSlices.push(y);
        AppState.frames = [newFrame];
        AppState.clips = [];
        AppState.activeClipId = null;
        this.updateAll(true);
        UIManager.showToast('Frames generados por tamaño con éxito.', 'success');
    },

    async guessGrid() {
        if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames primero (L)', 'warning'); return; }

        UIManager.showLoader('Analizando imagen para adivinar la parrilla...');
        DOM.guessGridButton.disabled = true;
        await new Promise(resolve => setTimeout(resolve, 50));

        try {
            const tolerance = parseInt(DOM.autoDetectToleranceInput.value, 10);
            const detectedFrames = await detectSpritesFromImage(DOM.imageDisplay, { tolerance, minSpriteSize: 8 });

            if (detectedFrames.length < 3) {
                UIManager.showToast('No se encontraron suficientes sprites para adivinar un patrón de parrilla.', 'warning');
                return;
            }

            const findMode = (arr) => {
                if (arr.length === 0) return null;
                const roundedArr = arr.map(val => Math.round(val / 4) * 4);
                const counts = roundedArr.reduce((acc, val) => {
                    if (val > 0) acc[val] = (acc[val] || 0) + 1;
                    return acc;
                }, {});
                if (Object.keys(counts).length === 0) return null;
                return parseInt(Object.keys(counts).reduce((a, b) => counts[a] > counts[b] ? a : b), 10);
            };

            const modeWidth = findMode(detectedFrames.map(f => f.rect.w));
            const modeHeight = findMode(detectedFrames.map(f => f.rect.h));

            if (modeWidth && modeHeight) {
                DOM.cellWInput.value = modeWidth;
                DOM.cellHInput.value = modeHeight;
                UIManager.showToast(`Tamaño de celda sugerido: ${modeWidth}x${modeHeight}. Haz clic en "Generar por Tamaño".`, 'success');
            } else {
                UIManager.showToast('No se pudo determinar un tamaño de celda consistente.', 'warning');
            }
        } catch (error) {
            console.error('Error adivinando la parrilla:', error);
            UIManager.showToast('Ocurrió un error al analizar la imagen.', 'danger');
        } finally {
            UIManager.hideLoader();
            DOM.guessGridButton.disabled = false;
        }
    },

    detectSprites() {
        if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames primero (L)', 'warning'); return; }
        if (AppState.frames.length > 0 && !confirm('Esta acción borrará los frames existentes. ¿Continuar?')) return;
        UIManager.showLoader('Detectando sprites...');
        DOM.autoDetectButton.disabled = true;
        DOM.autoDetectToolButton.disabled = true;
        setTimeout(async () => {
            try {
                const tolerance = parseInt(DOM.autoDetectToleranceInput.value, 10);
                const newFrames = await detectSpritesFromImage(DOM.imageDisplay, { tolerance });
                if (newFrames.length > 0) {
                    AppState.frames = newFrames;
                    AppState.clips = [];
                    AppState.activeClipId = null;
                    AppState.selectedFrameId = null;
                    UIManager.showToast(`¡Detección completada! Se encontraron ${newFrames.length} sprites.`, 'success');
                    this.updateAll(true);
                } else {
                    UIManager.showToast('No se encontraron sprites con la tolerancia actual.', 'warning');
                }
            } catch (error) {
                console.error('Error en detección de sprites:', error);
                UIManager.showToast('Ocurrió un error durante la detección.', 'danger');
            } finally {
                UIManager.hideLoader();
                DOM.autoDetectButton.disabled = false;
                DOM.autoDetectToolButton.disabled = false;
            }
        }, 50);
    }
};

document.addEventListener('DOMContentLoaded', () => App.init());
