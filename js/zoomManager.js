// --- Módulo de Gestión de Zoom y Vista (ZoomManager) ---
// Extraído de main.js para mejorar la modularidad y reducir el tamaño del orquestador.

import { DOM } from './1_dom.js';
import { AppState } from './2_appState.js';
import { CanvasView } from './5_canvasView.js';

export const ZoomManager = {
    apply() {
        DOM.imageContainer.style.transform = `scale(${AppState.zoomLevel})`;
        const pct = `${Math.round(AppState.zoomLevel * 100)}%`;
        DOM.zoomDisplay.textContent = pct;
        if (DOM.documentTitle) {
            DOM.documentTitle.textContent = `${AppState.currentFileName} @ ${pct}`;
        }
        CanvasView.drawAll();
    },
    zoomAt(newZoom, clientX, clientY) {
        const clamped = Math.max(0.1, Math.min(16, newZoom));
        const oldZoom = AppState.zoomLevel;
        if (Math.abs(clamped - oldZoom) < 1e-4) return;

        const rect = DOM.canvas.getBoundingClientRect();
        const imgX = (clientX - rect.left) / oldZoom;
        const imgY = (clientY - rect.top) / oldZoom;

        AppState.zoomLevel = clamped;
        this.apply();

        const newRect = DOM.canvas.getBoundingClientRect();
        const targetClientX = newRect.left + imgX * clamped;
        const targetClientY = newRect.top + imgY * clamped;
        DOM.editorArea.scrollLeft += targetClientX - clientX;
        DOM.editorArea.scrollTop += targetClientY - clientY;
        CanvasView.drawRulers();
    },
    zoomIn() {
        AppState.zoomLevel = Math.min(AppState.zoomLevel * 1.25, 16);
        this.apply();
    },
    zoomOut() {
        AppState.zoomLevel = Math.max(AppState.zoomLevel / 1.25, 0.1);
        this.apply();
    },
    fit() {
        if (!DOM.imageDisplay.complete || DOM.imageDisplay.naturalWidth === 0) return;
        const editorRect = DOM.editorArea.getBoundingClientRect();
        const viewWidth = editorRect.width - 60;
        const viewHeight = editorRect.height - 60;
        const scaleX = viewWidth / DOM.imageDisplay.naturalWidth;
        const scaleY = viewHeight / DOM.imageDisplay.naturalHeight;
        AppState.zoomLevel = Math.min(scaleX, scaleY, 1);
        this.apply();
    },
    zoomToRect(rect) {
        if (!rect) return;
        const editorRect = DOM.editorArea.getBoundingClientRect();
        // Añadir algo de padding a la vista
        const viewWidth = editorRect.width - 100;
        const viewHeight = editorRect.height - 100;

        const scaleX = viewWidth / rect.w;
        const scaleY = viewHeight / rect.h;
        
        // Establecer un nivel de zoom razonable, ni muy cerca ni muy lejos.
        AppState.zoomLevel = Math.min(scaleX, scaleY, 4); // Zoom máximo 4x
        this.apply();

        // Ahora, hacer scroll hacia el rectángulo.
        const scaledRectX = rect.x * AppState.zoomLevel;
        const scaledRectY = rect.y * AppState.zoomLevel;
        const scaledW = rect.w * AppState.zoomLevel;
        const scaledH = rect.h * AppState.zoomLevel;

        DOM.editorArea.scrollLeft = scaledRectX - (editorRect.width / 2) + (scaledW / 2);
        DOM.editorArea.scrollTop = scaledRectY - (editorRect.height / 2) + (scaledH / 2);
    }
};
