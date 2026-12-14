// --- Módulo de Historial (Undo/Redo) ---
// Encapsula toda la lógica para manejar las pilas de historial sin acoplamiento circular.

import { AppState } from './2_appState.js';
import { DOM } from './1_dom.js';

// Variables privadas del módulo usando un IIFE (Immediately Invoked Function Expression)
const HistoryManager = (() => {
    let historyStack = [],
        historyIndex = -1;
    let localHistoryStack = [],
        localHistoryIndex = -1,
        localHistoryFrameId = null;
    let onHistoryChangeCallback = null;

    const notifyChange = (needsRedraw = false) => {
        if (typeof onHistoryChangeCallback === 'function') {
            onHistoryChangeCallback(needsRedraw);
        }
    };

    const updateButtons = () => {
        const localUndo = localHistoryIndex > 0;
        const localRedo = localHistoryIndex < localHistoryStack.length - 1;
        const globalUndo = historyIndex > 0;
        const globalRedo = historyIndex < historyStack.length - 1;
        DOM.undoButton.disabled = !localUndo && !globalUndo;
        DOM.redoButton.disabled = !localRedo && !globalRedo;
    };

    const resetLocalState = () => {
        localHistoryStack = [];
        localHistoryIndex = -1;
        localHistoryFrameId = null;
        updateButtons();
    };

    const serializeLocalFrame = (frame) => JSON.stringify({
        type: frame.type,
        hSlices: frame.hSlices || [],
        vSlices: frame.vSlices || []
    });

    const applyLocalState = (frame, stateString) => {
        const state = JSON.parse(stateString);
        frame.type = state.type || (state.hSlices?.length || state.vSlices?.length ? 'group' : 'simple');
        frame.hSlices = state.hSlices || [];
        frame.vSlices = state.vSlices || [];
        if (frame.type !== 'group') {
            delete frame.hSlices;
            delete frame.vSlices;
        }
    };

    const loadState = (stateString) => {
        const state = JSON.parse(stateString);
        AppState.frames = state.frames;
        AppState.clips = state.clips;
        AppState.activeClipId = state.activeClipId;
        AppState.subFrameOffsets = state.subFrameOffsets || {};
        AppState.selectedFrameId = null;
        AppState.selectedSubFrameId = null;
        AppState.selectedSlice = null;
        localHistoryStack = [];
        localHistoryIndex = -1;
        localHistoryFrameId = null;
        notifyChange(true); // Notificar a los suscriptores (redibujar y persistir sesión)
    };

    return {
        updateButtons,
        setOnChangeCallback: (callback) => {
            onHistoryChangeCallback = callback;
        },
        ensureLocalBaseline: (frame) => {
            if (!frame) return;
            if (localHistoryFrameId !== frame.id || localHistoryStack.length === 0) {
                localHistoryStack = [serializeLocalFrame(frame)];
                localHistoryIndex = 0;
                localHistoryFrameId = frame.id;
                updateButtons();
            }
        },
        saveGlobalState: () => {
            historyStack = historyStack.slice(0, historyIndex + 1);
            historyStack.push(JSON.stringify({
                frames: AppState.frames,
                clips: AppState.clips,
                activeClipId: AppState.activeClipId,
                subFrameOffsets: AppState.subFrameOffsets
            }));
            historyIndex++;
            localHistoryStack = [];
            localHistoryIndex = -1;
            localHistoryFrameId = null;
            updateButtons(); 
            notifyChange(false); // Guardar metadatos en sesión sin redibujar todo
        },
        saveLocalState: () => {
            const frame = AppState.frames.find(f => f.id === AppState.selectedFrameId);
            if (!frame) return;
            if (localHistoryFrameId !== AppState.selectedFrameId) {
                localHistoryStack = [];
                localHistoryIndex = -1;
                localHistoryFrameId = AppState.selectedFrameId;
            }
            localHistoryStack = localHistoryStack.slice(0, localHistoryIndex + 1);
            localHistoryStack.push(serializeLocalFrame(frame));
            localHistoryIndex++;
            updateButtons(); 
            notifyChange(false); // Guardar metadatos en sesión sin redibujar todo
        },
        undo: () => {
            if (localHistoryIndex > 0) {
                localHistoryIndex--;
                const frame = AppState.frames.find(f => f.id === localHistoryFrameId);
                if (frame) {
                    applyLocalState(frame, localHistoryStack[localHistoryIndex]);
                }
                AppState.selectedSlice = null;
                updateButtons();
                notifyChange(true); // Redibujar y guardar estado deshecho
            } else if (historyIndex > 0) {
                historyIndex--;
                loadState(historyStack[historyIndex]);
                updateButtons();
            }
        },
        redo: () => {
            if (localHistoryIndex < localHistoryStack.length - 1) {
                localHistoryIndex++;
                const frame = AppState.frames.find(f => f.id === localHistoryFrameId);
                if (frame) {
                    applyLocalState(frame, localHistoryStack[localHistoryIndex]);
                }
                AppState.selectedSlice = null;
                updateButtons();
                notifyChange(true); // Redibujar y guardar estado rehecho
            } else if (historyIndex < historyStack.length - 1) {
                historyIndex++;
                loadState(historyStack[historyIndex]);
                updateButtons();
            }
        },
        getHistoryState: () => ({
            historyStack,
            historyIndex
        }),
        setHistoryState: (state) => {
            historyStack = state.historyStack || [];
            historyIndex = state.historyIndex === undefined ? -1 : state.historyIndex;
            updateButtons();
        },
        resetLocal: resetLocalState,
        reset: () => {
            historyStack = [];
            historyIndex = -1;
            resetLocalState();
        }
    };
})();

export { HistoryManager };