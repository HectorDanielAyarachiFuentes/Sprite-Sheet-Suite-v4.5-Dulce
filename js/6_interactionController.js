// --- Módulo Controlador de Interacción ---
// Escucha y gestiona toda la entrada del usuario (ratón, teclado).

import { DOM } from './1_dom.js';
import { AppState } from './2_appState.js';
import { HistoryManager } from './3_historyManager.js';
import { UIManager } from './4_uiManager.js';
import { CanvasView } from './5_canvasView.js';
import { InteractionState, getResizeHandles } from './interactionState.js';

export { InteractionState, getResizeHandles };

let appInstance = null;
export const setApp = (app) => { appInstance = app; };
const getApp = () => appInstance || (typeof window !== 'undefined' ? window.App : null);


const getMousePos = (e) => {
    const rect = DOM.canvas.getBoundingClientRect();
    return {
        x: (e.clientX - rect.left) / AppState.zoomLevel,
        y: (e.clientY - rect.top) / AppState.zoomLevel
    };
};

const snap = (value, gridSize) => {
    if (!AppState.isSnapToGridEnabled || gridSize <= 0) return Math.round(value);
    return Math.round(value / gridSize) * gridSize;
}

const getSubFrameAtPos = (pos) => {
    // Itera hacia atrás para obtener el frame superior
    return AppState.getFlattenedFrames().slice().reverse().find(f => 
        pos.x >= f.rect.x && pos.x <= f.rect.x + f.rect.w && 
        pos.y >= f.rect.y && pos.y <= f.rect.y + f.rect.h
    );
};

const getFrameAtPos = (pos) => AppState.frames.slice().reverse().find(f => pos.x >= f.rect.x && pos.x <= f.rect.x + f.rect.w && pos.y >= f.rect.y && pos.y <= f.rect.y + f.rect.h);


const getHandleAtPos = (pos) => {
    if (AppState.isLocked) return null;
    const frame = AppState.frames.find(f => f.id === AppState.selectedFrameId);
    if (!frame) return null;
    const handleSize = InteractionState.HANDLE_SIZE / AppState.zoomLevel;
    for (const [name, handlePos] of Object.entries(getResizeHandles(frame.rect))) {
        if (Math.abs(pos.x - handlePos.x) < handleSize / 2 && Math.abs(pos.y - handlePos.y) < handleSize / 2) return name;
    }
    return null;
};

// --- MODIFICADO --- Ahora busca la línea en el frame que se le pase
const getSliceAtPos = (pos, frame) => {
    if (!frame || frame.type !== 'group') return null;
    const sliceHandleWidth = InteractionState.SLICE_HANDLE_WIDTH / AppState.zoomLevel;

    // Buscar slices horizontales
    for (let i = 0; i < frame.hSlices.length; i++) {
        if (Math.abs(pos.y - (frame.rect.y + frame.hSlices[i])) < sliceHandleWidth / 2) {
            return { axis: 'h', index: i, frameId: frame.id };
        }
    }

    // Buscar slices verticales (sin mutar frame.hSlices)
    const yCoords = [0, ...[...frame.hSlices].sort((a, b) => a - b), frame.rect.h];
    const rowIndex = yCoords.findIndex((y, i) => pos.y >= frame.rect.y + y && pos.y < frame.rect.y + yCoords[i + 1]);
    if (rowIndex === -1) return null;
    for (let i = 0; i < frame.vSlices.length; i++) {
        const slice = frame.vSlices[i],
            xPos = slice.rowOverrides[rowIndex] !== undefined ? slice.rowOverrides[rowIndex] : slice.globalX;
        if (xPos === null) continue;
        if (Math.abs(pos.x - (frame.rect.x + xPos)) < sliceHandleWidth / 2) {
            return { axis: 'v', index: i, rowIndex: rowIndex, frameId: frame.id };
        }
    }
    return null;
};

// --- Pixel Eraser: Borra píxeles directamente de la imagen ---
let _pixelEraserCanvas = null;
let _pixelEraserCtx = null;
let _pixelEraserLastPos = null;
let _pixelEraserPreviewTimer = null;

const commitPixelEraserImage = (isFinal = false) => {
    if (!_pixelEraserCanvas) return;
    const app = getApp();
    if (app) {
        app.isModifyingImage = true;
        app.isPixelEraserStroke = !isFinal;
        app.isSilentImageCommit = isFinal;
        app.modificationMessage = null;
    }
    DOM.imageDisplay.src = _pixelEraserCanvas.toDataURL('image/png');
};

const beginPixelErase = (posX, posY) => {
    const imageEl = DOM.imageDisplay;
    if (!imageEl || !imageEl.complete || imageEl.naturalWidth === 0) return;

    if (!_pixelEraserCanvas) {
        _pixelEraserCanvas = document.createElement('canvas');
        _pixelEraserCtx = _pixelEraserCanvas.getContext('2d');
    }
    _pixelEraserCanvas.width = imageEl.naturalWidth;
    _pixelEraserCanvas.height = imageEl.naturalHeight;
    _pixelEraserCtx.clearRect(0, 0, _pixelEraserCanvas.width, _pixelEraserCanvas.height);
    _pixelEraserCtx.drawImage(imageEl, 0, 0);

    const brushSize = AppState.pixelEraserSize;
    _pixelEraserCtx.save();
    _pixelEraserCtx.globalCompositeOperation = 'destination-out';
    _pixelEraserCtx.beginPath();
    _pixelEraserCtx.arc(posX, posY, brushSize / 2, 0, Math.PI * 2);
    _pixelEraserCtx.fill();
    _pixelEraserCtx.restore();

    _pixelEraserLastPos = { x: posX, y: posY };
    commitPixelEraserImage(false);
};

const continuePixelErase = (posX, posY) => {
    if (!_pixelEraserCanvas || !_pixelEraserCtx) return;
    const brushSize = AppState.pixelEraserSize;
    const prev = _pixelEraserLastPos || { x: posX, y: posY };

    _pixelEraserCtx.save();
    _pixelEraserCtx.globalCompositeOperation = 'destination-out';
    _pixelEraserCtx.lineCap = 'round';
    _pixelEraserCtx.lineJoin = 'round';
    _pixelEraserCtx.lineWidth = brushSize;
    _pixelEraserCtx.beginPath();
    _pixelEraserCtx.moveTo(prev.x, prev.y);
    _pixelEraserCtx.lineTo(posX, posY);
    _pixelEraserCtx.stroke();
    _pixelEraserCtx.restore();

    _pixelEraserLastPos = { x: posX, y: posY };

    if (!_pixelEraserPreviewTimer) {
        _pixelEraserPreviewTimer = setTimeout(() => {
            _pixelEraserPreviewTimer = null;
            commitPixelEraserImage(false);
        }, 60);
    }
};

const endPixelErase = () => {
    if (_pixelEraserPreviewTimer) {
        clearTimeout(_pixelEraserPreviewTimer);
        _pixelEraserPreviewTimer = null;
    }
    _pixelEraserLastPos = null;
    commitPixelEraserImage(true);
};

const InteractionController = (() => {

    const handleMouseDown = (e) => {
        const pos = getMousePos(e);
        InteractionState.startPos = pos;
        const frameAtClick = getFrameAtPos(pos);
        const subFrameAtClick = getSubFrameAtPos(pos);

        // Lógica de Slicing Universal (Crear nuevas líneas)
        if (frameAtClick && (e.altKey || e.ctrlKey || e.metaKey)) {
            if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames para editar (L)', 'warning'); return; }
            e.preventDefault();
            AppState.selectedFrameId = frameAtClick.id;
            HistoryManager.ensureLocalBaseline(frameAtClick);
            if (frameAtClick.type !== 'group') {
                frameAtClick.type = 'group'; frameAtClick.hSlices = []; frameAtClick.vSlices = [];
            }
            if (e.altKey) { frameAtClick.hSlices.push(pos.y - frameAtClick.rect.y); }
            else {
                const yCoords = [0, ...[...frameAtClick.hSlices].sort((a, b) => a - b), frameAtClick.rect.h];
                const rowIndex = yCoords.findIndex((y, i) => pos.y >= frameAtClick.rect.y + y && pos.y < frameAtClick.rect.y + yCoords[i + 1]);
                if (rowIndex > -1) {
                    const newVSlice = { id: Date.now(), globalX: null, rowOverrides: { [rowIndex]: pos.x - frameAtClick.rect.x } };
                    frameAtClick.vSlices.push(newVSlice);
                }
            }
            HistoryManager.saveLocalState();
            getApp()?.updateAll(false);
            return;
        }

        switch (AppState.activeTool) {
            case 'select':
                if (AppState.isLocked) {
                    UIManager.showToast('Frames bloqueados. Desbloquéalos para mover/redimensionar (L).', 'warning');
                    AppState.selectedFrameId = frameAtClick ? frameAtClick.id : null;
                    AppState.selectedSubFrameId = subFrameAtClick ? subFrameAtClick.id : null;
                    AppState.selectedSlice = null; // Deseleccionar slice si los frames están bloqueados
                    getApp()?.updateAll(false);
                    return;
                }
                
                const handleAtClick = getHandleAtPos(InteractionState.startPos);
                const sliceAtClick = getSliceAtPos(pos, frameAtClick);
                
                if (handleAtClick) {
                    InteractionState.isActionPending = true;
                    InteractionState.pendingAction = 'resize';
                    InteractionState.resizeHandle = handleAtClick;
                    AppState.selectedSubFrameId = null; // Deseleccionar sub-frame al redimensionar
                    AppState.selectedSlice = null; // Al redimensionar, deseleccionamos cualquier línea
                } else if (sliceAtClick) {
                    // Si se hizo clic en una línea, nos preparamos para arrastrarla.
                    HistoryManager.ensureLocalBaseline(frameAtClick);
                    InteractionState.isActionPending = true;
                    InteractionState.pendingAction = 'dragSlice';
                    AppState.selectedSlice = sliceAtClick;
                    AppState.selectedFrameId = frameAtClick.id;
                    InteractionState.draggedSlice = sliceAtClick;
                } else if (frameAtClick) {
                    // Si no se hizo clic en una línea o handle, nos preparamos para arrastrar el frame.
                    if (AppState.selectedFrameId !== frameAtClick.id) HistoryManager.resetLocal();
                    AppState.selectedFrameId = frameAtClick.id;
                    AppState.selectedSubFrameId = subFrameAtClick ? subFrameAtClick.id : null;
                    AppState.selectedSlice = null; // Deseleccionamos cualquier línea anterior
                    InteractionState.isActionPending = true;
                    InteractionState.dragStartFrameRect = { ...frameAtClick.rect }; // Guardar rect original
                    InteractionState.pendingAction = 'drag';
                } else {
                    // Clic en el vacío
                    AppState.selectedFrameId = null;
                    AppState.selectedSubFrameId = null;
                    AppState.selectedSlice = null;
                }
                break;
            case 'create':
                 if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames para crear nuevos (L)', 'warning'); return; }
                if (!frameAtClick) {
                    AppState.selectedFrameId = null; AppState.selectedSlice = null;
                    InteractionState.isDrawing = true;
                    InteractionState.newRect = { x: InteractionState.startPos.x, y: InteractionState.startPos.y, w: 0, h: 0 };
                }
                break;
            case 'eraser':
                 if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames para borrar (L)', 'warning'); return; }
                if (frameAtClick) getApp()?.deleteFrame(frameAtClick.id);
                break;
            case 'pixelEraser':
                // Iniciar el borrado de píxeles de la imagen
                InteractionState.isPixelErasing = true;
                beginPixelErase(pos.x, pos.y);
                return; // No actualizar frames, solo borrar
        }
        
        if (AppState.activeTool !== 'eraser') {
            getApp()?.updateAll(false);
        }
    };
    
    // El resto de los manejadores (mousemove, mouseup, dblclick) no necesitan cambios significativos.
    // Solo modificamos handleKeyDown.
    const handleMouseMove = (e) => {
         const pos = getMousePos(e);

        // --- LÓGICA ANTI-JITTER ---
        // Si hay una acción pendiente (ej. el usuario ha hecho clic pero no ha movido el ratón lo suficiente)...
        if (InteractionState.isActionPending) {
            const dx = pos.x - InteractionState.startPos.x;
            const dy = pos.y - InteractionState.startPos.y;
            // ...comprobamos si se ha superado el umbral de movimiento.
            if (Math.sqrt(dx * dx + dy * dy) > InteractionState.DRAG_THRESHOLD) {
                // Si se supera, iniciamos la acción real (arrastrar, redimensionar, etc.)
                if (InteractionState.pendingAction === 'resize') InteractionState.isResizing = true;
                if (InteractionState.pendingAction === 'dragSlice') InteractionState.isDraggingSlice = true;
                if (InteractionState.pendingAction === 'drag') InteractionState.isDragging = true;
                
                // Y reseteamos los flags de acción pendiente.
                InteractionState.isActionPending = false;
                InteractionState.pendingAction = null;
            }
        }

        const frameAtPos = getFrameAtPos(pos);
        
        if (AppState.isLocked) { DOM.canvas.style.cursor = 'not-allowed'; } 
        else if (AppState.activeTool === 'select') {
            const handle = getHandleAtPos(pos);
            const slice = getSliceAtPos(pos, frameAtPos);
            if (handle) {
                if (handle === 'tl' || handle === 'br') DOM.canvas.style.cursor = 'nwse-resize';
                else if (handle === 'tr' || handle === 'bl') DOM.canvas.style.cursor = 'nesw-resize';
                else if (handle === 't' || handle === 'b') DOM.canvas.style.cursor = 'ns-resize';
                else if (handle === 'l' || handle === 'r') DOM.canvas.style.cursor = 'ew-resize';
                else DOM.canvas.style.cursor = 'pointer';
            } else if (slice) {
                DOM.canvas.style.cursor = slice.axis === 'v' ? 'ew-resize' : 'ns-resize';
            } else if (frameAtPos) {
                DOM.canvas.style.cursor = 'move';
            } else {
                DOM.canvas.style.cursor = 'default';
            }
        } 
        else if (AppState.activeTool === 'create') { DOM.canvas.style.cursor = 'crosshair'; }
        else if (AppState.activeTool === 'pixelEraser') { DOM.canvas.style.cursor = 'none'; }
        
        DOM.canvas.classList.toggle('cursor-eraser', AppState.activeTool === 'eraser');
        DOM.canvas.classList.toggle('cursor-pixel-eraser', AppState.activeTool === 'pixelEraser');

        // Actualizar posición del ratón siempre (para el preview del brush)
        InteractionState.lastMousePos = pos;

        // Si el borrador de píxeles está activo y arrastrando, borrar
        if (InteractionState.isPixelErasing && AppState.activeTool === 'pixelEraser') {
            continuePixelErase(pos.x, pos.y);
            // Seguimos adelante para que CanvasView.drawAll() dibuje el cursor
        }

        // ... (el resto de la lógica de mousemove no cambia)
        if (InteractionState.isResizing && AppState.selectedFrameId !== null) {
            const frame = AppState.frames.find(f => f.id === AppState.selectedFrameId);
            if (frame) {
                const snappedPos = { x: snap(pos.x, AppState.gridSize), y: snap(pos.y, AppState.gridSize) };
                let { x, y, w, h } = frame.rect;
                const ox2 = x + w, oy2 = y + h;
                if (InteractionState.resizeHandle.includes('l')) x = snappedPos.x;
                if (InteractionState.resizeHandle.includes('t')) y = snappedPos.y;
                if (InteractionState.resizeHandle.includes('r')) w = snappedPos.x - x;
                if (InteractionState.resizeHandle.includes('b')) h = snappedPos.y - y;
                if (InteractionState.resizeHandle.includes('l')) w = ox2 - x;
                if (InteractionState.resizeHandle.includes('t')) h = oy2 - y;
                frame.rect = { x, y, w, h };
            }
        } else if (InteractionState.isDragging && AppState.selectedFrameId !== null) {
            const frame = AppState.frames.find(f => f.id === AppState.selectedFrameId);
            if (frame && InteractionState.dragStartFrameRect) {
                const dx = pos.x - InteractionState.startPos.x;
                const dy = pos.y - InteractionState.startPos.y;
                
                const newX = InteractionState.dragStartFrameRect.x + dx;
                const newY = InteractionState.dragStartFrameRect.y + dy;

                frame.rect.x = snap(newX, AppState.gridSize);
                frame.rect.y = snap(newY, AppState.gridSize);
            }
        } else if (InteractionState.isDraggingSlice && AppState.selectedFrameId !== null) {
            const frame = AppState.frames.find(f => f.id === AppState.selectedFrameId);
            if (frame && InteractionState.draggedSlice) {
                if (InteractionState.draggedSlice.axis === 'v') {
                    let newX = Math.max(0, Math.min(pos.x - frame.rect.x, frame.rect.w));
                    const vSlice = frame.vSlices[InteractionState.draggedSlice.index];
                    if (e.altKey) vSlice.rowOverrides[InteractionState.draggedSlice.rowIndex] = newX;
                    else vSlice.globalX = newX;
                } else {
                    let newY = Math.max(0, Math.min(pos.y - frame.rect.y, frame.rect.h));
                    frame.hSlices[InteractionState.draggedSlice.index] = newY;
                }
            }
        } else if (InteractionState.isDrawing && InteractionState.newRect) {
            InteractionState.newRect.w = pos.x - InteractionState.newRect.x;
            InteractionState.newRect.h = pos.y - InteractionState.newRect.y;
        }
        
        CanvasView.drawAll();
    };

    const handleMouseUp = (e) => {
        // ... (código de mouseup sin cambios)
        let stateChanged = false;
        if (InteractionState.isResizing || InteractionState.isDragging || InteractionState.isDraggingSlice) {
            const frame = AppState.frames.find(f => f.id === AppState.selectedFrameId);
            if (frame) {
                if (frame.rect.w < 0) { frame.rect.x += frame.rect.w; frame.rect.w *= -1; }
                if (frame.rect.h < 0) { frame.rect.y += frame.rect.h; frame.rect.h *= -1; }
            }
            if (InteractionState.isDraggingSlice) HistoryManager.saveLocalState();
            else stateChanged = true;
        } else if (InteractionState.isDrawing && InteractionState.newRect) {
            if (InteractionState.newRect.w < 0) { InteractionState.newRect.x += InteractionState.newRect.w; InteractionState.newRect.w *= -1; }
            if (InteractionState.newRect.h < 0) { InteractionState.newRect.y += InteractionState.newRect.h; InteractionState.newRect.h *= -1; }
            if (InteractionState.newRect.w > 4 && InteractionState.newRect.h > 4) {
                getApp()?.addNewFrame(InteractionState.newRect);
                stateChanged = true;
            }
        }
        
        // Resetear borrador de píxeles
        if (InteractionState.isPixelErasing) {
            InteractionState.isPixelErasing = false;
            endPixelErase();
            return;
        }
        // Resetear todos los estados de interacción
        InteractionState.isDrawing = InteractionState.isDragging = InteractionState.isResizing = InteractionState.isDraggingSlice = false;
        InteractionState.isActionPending = false; InteractionState.pendingAction = null;
        InteractionState.newRect = InteractionState.resizeHandle = InteractionState.draggedSlice = InteractionState.dragStartFrameRect = null;
        
        getApp()?.updateAll(stateChanged);
    };

    const handleDoubleClick = (e) => {
        // ... (código de doubleclick sin cambios)
        const subFrame = AppState.getFlattenedFrames().slice().reverse().find(f => {
            const pos = getMousePos(e);
            return pos.x >= f.rect.x && pos.x <= f.rect.x + f.rect.w && pos.y >= f.rect.y && pos.y <= f.rect.y + f.rect.h;
        });
        if (subFrame) {
            const clip = AppState.getActiveClip();
            if (!clip) { UIManager.showToast('Crea un clip de animación primero.', 'warning'); return; }
            const idx = clip.frameIds.indexOf(subFrame.id);
            if (idx > -1) {
                clip.frameIds.splice(idx, 1);
                UIManager.showToast(`Frame F${subFrame.id} quitado de "${clip.name}".`, 'info');
            } else {
                clip.frameIds.push(subFrame.id);
                UIManager.showToast(`Frame F${subFrame.id} añadido a "${clip.name}".`, 'success');
            }
            getApp()?.updateAll(false);
        }
    };
    const handleKeyDown = (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;

        // Evitar atajos del editor cuando la pantalla de bienvenida o modales están abiertos
        if (DOM.welcomeScreen && DOM.welcomeScreen.style.display !== 'none') return;
        if (DOM.interpolatorModal && !DOM.interpolatorModal.classList.contains('hidden')) {
            if (e.key === 'Escape') DOM.closeInterpolatorModalBtn?.click();
            return;
        }

        // --- LÓGICA DE BORRADO MEJORADA ---
        if ((e.key === 'Delete' || e.key === 'Backspace') && !AppState.isLocked) {
            e.preventDefault();

            // Prioridad 1: Borrar la línea seleccionada
            if (AppState.selectedSlice) {
                const frame = AppState.frames.find(f => f.id === AppState.selectedSlice.frameId);
                if (frame) {
                    HistoryManager.ensureLocalBaseline(frame);
                    if (AppState.selectedSlice.axis === 'v') {
                        frame.vSlices.splice(AppState.selectedSlice.index, 1);
                    } else { // axis 'h'
                        frame.hSlices.splice(AppState.selectedSlice.index, 1);
                    }
                    AppState.selectedSlice = null; // Deseleccionar
                    HistoryManager.saveLocalState(); // Guardar el cambio en el historial local del frame
                    getApp()?.updateAll(false);
                }
            }
            // Prioridad 2: Si no hay línea, borrar el frame seleccionado
            else if (AppState.selectedFrameId !== null) {
                getApp()?.deleteFrame(AppState.selectedFrameId);
            }
        }
        
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); HistoryManager.undo(); return; }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); HistoryManager.redo(); return; }
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        const key = e.key.toLowerCase();
        if (key === 'c') { e.preventDefault(); getApp()?.setActiveTool('create'); }
        if (key === 'v') { e.preventDefault(); getApp()?.setActiveTool('select'); }
        if (key === 'b') { e.preventDefault(); getApp()?.removeBackground(); }
        if (key === 'e') { e.preventDefault(); getApp()?.setActiveTool('eraser'); }
        if (key === 'p') {
            e.preventDefault();
            if (AppState.activeTool === 'pixelEraser') { getApp()?.setActiveTool('select'); getApp()?.hideActivePopup(); }
            else { getApp()?.setActiveTool('pixelEraser'); getApp()?.togglePixelEraserPopup(); }
        }
        if (key === 'l') { e.preventDefault(); getApp()?.toggleLock(); }
        if (key === 'i') { e.preventDefault(); getApp()?.openFrameInterpolator(); }
        if (key === 'g') { 
            e.preventDefault(); 
            DOM.snapToGridCheckbox.checked = !DOM.snapToGridCheckbox.checked;
            DOM.snapToGridCheckbox.dispatchEvent(new Event('change'));
        }
    };
    
    return {
        init(app) {
            if (app) appInstance = app;
            DOM.canvas.addEventListener('mousedown', handleMouseDown);
            DOM.canvas.addEventListener('mousemove', handleMouseMove);
            document.addEventListener('mouseup', handleMouseUp);
            DOM.canvas.addEventListener('dblclick', handleDoubleClick);
            document.addEventListener('keydown', handleKeyDown);
        }
    };
})();

export { InteractionController };