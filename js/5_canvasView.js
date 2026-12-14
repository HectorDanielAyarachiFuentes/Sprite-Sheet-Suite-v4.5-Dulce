// --- Módulo de la Vista del Canvas ---
// Responsable de todo el dibujo en el canvas principal y las reglas.

import { DOM, CTX } from './1_dom.js';
import { AppState } from './2_appState.js';
import { InteractionState, getResizeHandles } from './interactionState.js';

const CanvasView = (() => {
    const HANDLE_SIZE = 8;

    const getTheme = () => {
        const styles = getComputedStyle(document.documentElement);
        return {
            danger: styles.getPropertyValue('--danger').trim() || '#f7768e',
            warning: styles.getPropertyValue('--warning').trim() || '#e0af68',
            primary: styles.getPropertyValue('--primary').trim() || '#7aa2f7',
            panelHeader: styles.getPropertyValue('--ps-bg-panel-header').trim() || '#252743',
            fontSans: styles.getPropertyValue('--font-sans').trim() || '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
        };
    };
    
    const drawGrid = () => {
        if (!AppState.isSnapToGridEnabled || AppState.gridSize <= 0) return;

        const { width, height } = DOM.canvas;
        const gridSize = AppState.gridSize;
        const zoom = AppState.zoomLevel;

        CTX.main.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        CTX.main.lineWidth = 1 / zoom;
        CTX.main.beginPath();

        for (let x = 0; x <= width; x += gridSize) {
            CTX.main.moveTo(x, 0);
            CTX.main.lineTo(x, height);
        }

        for (let y = 0; y <= height; y += gridSize) {
            CTX.main.moveTo(0, y);
            CTX.main.lineTo(width, y);
        }
        CTX.main.stroke();
    };

    return {
        drawAll() {
            const theme = getTheme();
            CTX.main.clearRect(0, 0, DOM.canvas.width, DOM.canvas.height);
            drawGrid(); // Dibujar la cuadrícula primero

            const activeClip = AppState.getActiveClip();
            const allSubFrames = AppState.getFlattenedFrames();

            AppState.frames.forEach(frame => {
                const isSelected = AppState.selectedFrameId === frame.id;
                CTX.main.strokeStyle = isSelected ? theme.danger : 'rgba(122, 162, 247, 0.5)';
                CTX.main.lineWidth = isSelected ? 2 / AppState.zoomLevel : 1 / AppState.zoomLevel;
                CTX.main.setLineDash(frame.type === 'group' ? [4 / AppState.zoomLevel, 4 / AppState.zoomLevel] : []);
                CTX.main.strokeRect(frame.rect.x, frame.rect.y, frame.rect.w, frame.rect.h);
                CTX.main.setLineDash([]);

                if (isSelected && !AppState.isLocked) this.drawResizeHandles(frame.rect, theme);

                if (frame.type === 'group') {
                    const sliceColor = theme.danger;
                    const overrideColor = theme.warning;
                    const selectedSliceColor = theme.warning; // Color para la línea seleccionada
                    CTX.main.lineWidth = 1 / AppState.zoomLevel;

                    // --- MODIFICADO --- Dibujar slices horizontales con resaltado de selección
                    frame.hSlices.forEach((sliceY, index) => {
                        const isSelectedSlice = AppState.selectedSlice && AppState.selectedSlice.frameId === frame.id && AppState.selectedSlice.axis === 'h' && AppState.selectedSlice.index === index;
                        CTX.main.strokeStyle = isSelectedSlice ? selectedSliceColor : sliceColor;
                        CTX.main.beginPath();
                        CTX.main.moveTo(frame.rect.x, frame.rect.y + sliceY);
                        CTX.main.lineTo(frame.rect.x + frame.rect.w, frame.rect.y + sliceY);
                        CTX.main.stroke();
                    });

                    // --- MODIFICADO --- Dibujar slices verticales con resaltado de selección (sin mutar frame.hSlices)
                    const yCoords = [0, ...[...frame.hSlices].sort((a, b) => a - b), frame.rect.h];
                    for (let i = 0; i < yCoords.length - 1; i++) {
                        const rowYStart = frame.rect.y + yCoords[i];
                        const rowYEnd = frame.rect.y + yCoords[i + 1];
                        frame.vSlices.forEach((slice, sliceIndex) => {
                            const xPos = slice.rowOverrides[i] !== undefined ? slice.rowOverrides[i] : slice.globalX;
                            if (xPos === null) return;
                            
                            const isOverridden = slice.rowOverrides[i] !== undefined;
                            const isSelectedSlice = AppState.selectedSlice && AppState.selectedSlice.frameId === frame.id && AppState.selectedSlice.axis === 'v' && AppState.selectedSlice.index === sliceIndex;
                            
                            CTX.main.strokeStyle = isSelectedSlice ? selectedSliceColor : (isOverridden ? overrideColor : sliceColor);
                            CTX.main.beginPath();
                            CTX.main.moveTo(frame.rect.x + xPos, rowYStart);
                            CTX.main.lineTo(frame.rect.x + xPos, rowYEnd);
                            CTX.main.stroke();
                        });
                    }
                }
            });

            allSubFrames.forEach(subFrame => {
                const isIncluded = activeClip?.frameIds.includes(subFrame.id);
                const isSelected = AppState.selectedSubFrameId === subFrame.id;

                if (isSelected) {
                    CTX.main.fillStyle = 'rgba(224, 175, 104, 0.28)'; // Amarillo para resaltar
                    CTX.main.strokeStyle = theme.warning;
                    CTX.main.lineWidth = 2 / AppState.zoomLevel;
                    CTX.main.fillRect(subFrame.rect.x, subFrame.rect.y, subFrame.rect.w, subFrame.rect.h);
                    CTX.main.strokeRect(subFrame.rect.x, subFrame.rect.y, subFrame.rect.w, subFrame.rect.h);
                } else {
                    CTX.main.fillStyle = isIncluded ? 'rgba(122, 162, 247, 0.15)' : 'rgba(30,30,45,0.4)';
                    CTX.main.fillRect(subFrame.rect.x, subFrame.rect.y, subFrame.rect.w, subFrame.rect.h);
                }

                if (subFrame.rect.w > 8 && subFrame.rect.h > 8) {
                    CTX.main.fillStyle = isSelected ? theme.warning : (isIncluded ? 'rgba(255,255,255,0.8)' : 'rgba(169,177,214,0.6)');
                    CTX.main.font = `${12 / AppState.zoomLevel}px ${theme.fontSans}`;
                    const idText = typeof subFrame.id === 'string' ? subFrame.id.split('_')[0] : subFrame.id;
                    CTX.main.fillText(`F${idText}`, subFrame.rect.x + (4 / AppState.zoomLevel), subFrame.rect.y + (14 / AppState.zoomLevel));
                }
            });

            if (InteractionState.isResizing && AppState.selectedFrameId !== null) {
                const frame = AppState.frames.find(f => f.id === AppState.selectedFrameId);
                if (frame) {
                    const { x, y, w, h } = frame.rect;
                    CTX.main.strokeStyle = 'rgba(122, 162, 247, 0.7)';
                    CTX.main.lineWidth = 1 / AppState.zoomLevel;
                    CTX.main.setLineDash([5 / AppState.zoomLevel, 3 / AppState.zoomLevel]);
                    CTX.main.beginPath();
                    if (InteractionState.resizeHandle.includes('t') || InteractionState.resizeHandle.includes('b')) {
                        CTX.main.moveTo(0, y); CTX.main.lineTo(DOM.canvas.width, y);
                        CTX.main.moveTo(0, y + h); CTX.main.lineTo(DOM.canvas.width, y + h);
                    }
                    if (InteractionState.resizeHandle.includes('l') || InteractionState.resizeHandle.includes('r')) {
                        CTX.main.moveTo(x, 0); CTX.main.lineTo(x, DOM.canvas.height);
                        CTX.main.moveTo(x + w, 0); CTX.main.lineTo(x + w, DOM.canvas.height);
                    }
                    CTX.main.stroke();
                    CTX.main.setLineDash([]);
                }
            }

            if (InteractionState.isDrawing && InteractionState.newRect) {
                CTX.main.strokeStyle = theme.warning;
                CTX.main.lineWidth = 1 / AppState.zoomLevel;
                CTX.main.strokeRect(InteractionState.newRect.x, InteractionState.newRect.y, InteractionState.newRect.w, InteractionState.newRect.h);
            }

            // --- Pixel Eraser Brush Preview ---
            if (AppState.activeTool === 'pixelEraser') {
                const mp = InteractionState.lastMousePos;
                const r = AppState.pixelEraserSize / 2;
                const lw = 1.5 / AppState.zoomLevel;

                // Sombra oscura para contraste sobre fondos claros
                CTX.main.strokeStyle = 'rgba(0, 0, 0, 0.6)';
                CTX.main.lineWidth = lw * 2.5;
                CTX.main.setLineDash([]);
                CTX.main.beginPath();
                CTX.main.arc(mp.x, mp.y, r, 0, Math.PI * 2);
                CTX.main.stroke();

                // Círculo blanco punteado principal
                CTX.main.strokeStyle = 'rgba(255, 255, 255, 0.9)';
                CTX.main.lineWidth = lw;
                CTX.main.setLineDash([3 / AppState.zoomLevel, 2 / AppState.zoomLevel]);
                CTX.main.beginPath();
                CTX.main.arc(mp.x, mp.y, r, 0, Math.PI * 2);
                CTX.main.stroke();
                CTX.main.setLineDash([]);

                // Cruz central pequeña
                const cs = 2 / AppState.zoomLevel;
                CTX.main.strokeStyle = 'rgba(255, 255, 255, 0.85)';
                CTX.main.lineWidth = lw;
                CTX.main.beginPath();
                CTX.main.moveTo(mp.x - cs, mp.y); CTX.main.lineTo(mp.x + cs, mp.y);
                CTX.main.moveTo(mp.x, mp.y - cs); CTX.main.lineTo(mp.x, mp.y + cs);
                CTX.main.stroke();
            }

            this.drawRulers();
        },
        drawResizeHandles(rect, theme = getTheme()) {
            const handleSize = HANDLE_SIZE / AppState.zoomLevel;
            CTX.main.fillStyle = theme.danger;
            const half = handleSize / 2;
            const handles = getResizeHandles(rect);
            Object.values(handles).forEach(handle => CTX.main.fillRect(handle.x - half, handle.y - half, handleSize, handleSize));
        },
        drawRulers() {
            const theme = getTheme();
            const targetTopW = Math.max(1, (DOM.editorArea.clientWidth || 300) - 30);
            const targetLeftH = Math.max(1, (DOM.editorArea.clientHeight || 300) - 30);
            if (DOM.rulerTop.width !== targetTopW) DOM.rulerTop.width = targetTopW;
            if (DOM.rulerTop.height !== 30) DOM.rulerTop.height = 30;
            if (DOM.rulerLeft.width !== 30) DOM.rulerLeft.width = 30;
            if (DOM.rulerLeft.height !== targetLeftH) DOM.rulerLeft.height = targetLeftH;

            CTX.rulerTop.clearRect(0, 0, DOM.rulerTop.width, DOM.rulerTop.height);
            CTX.rulerLeft.clearRect(0, 0, DOM.rulerLeft.width, DOM.rulerLeft.height);

            // Fondo del panel para que la regla no se vea transparente/negra
            CTX.rulerTop.fillStyle = theme.panelHeader;
            CTX.rulerTop.fillRect(0, 0, DOM.rulerTop.width, DOM.rulerTop.height);
            CTX.rulerLeft.fillStyle = theme.panelHeader;
            CTX.rulerLeft.fillRect(0, 0, DOM.rulerLeft.width, DOM.rulerLeft.height);

            if (!DOM.imageDisplay.src || !DOM.imageDisplay.complete) return;

            const scrollLeft = DOM.editorArea.scrollLeft;
            const scrollTop = DOM.editorArea.scrollTop;

            const rulerTextColor = theme.primary;   // azul acento — visible sobre el fondo oscuro
            const rulerTickColor = '#4a5080';       // gris-azul para los ticks menores

            CTX.rulerTop.font = CTX.rulerLeft.font = `10px ${theme.fontSans}`;
            CTX.rulerTop.fillStyle = CTX.rulerLeft.fillStyle = rulerTextColor;
            CTX.rulerTop.strokeStyle = CTX.rulerLeft.strokeStyle = rulerTickColor;

            let step = 10;
            if (AppState.zoomLevel >= 4) step = 5;
            if (AppState.zoomLevel < 0.5) step = 50;
            if (AppState.zoomLevel < 0.2) step = 100;
            const majorStep = step * 5;

            for (let x = 0; x <= DOM.imageDisplay.naturalWidth; x += step) {
                const screenX = Math.round(x * AppState.zoomLevel - scrollLeft) + 0.5;
                if (screenX < -40 || screenX > DOM.rulerTop.width + 40) continue;
                const isMajor = x % majorStep === 0;
                CTX.rulerTop.beginPath();
                CTX.rulerTop.moveTo(screenX, isMajor ? 15 : 22);
                CTX.rulerTop.lineTo(screenX, 30);
                CTX.rulerTop.stroke();
                if (isMajor) CTX.rulerTop.fillText(x, screenX + 2, 12);
            }

            for (let y = 0; y <= DOM.imageDisplay.naturalHeight; y += step) {
                const screenY = Math.round(y * AppState.zoomLevel - scrollTop) + 0.5;
                if (screenY < -40 || screenY > DOM.rulerLeft.height + 40) continue;
                const isMajor = y % majorStep === 0;
                CTX.rulerLeft.beginPath();
                CTX.rulerLeft.moveTo(isMajor ? 15 : 22, screenY);
                CTX.rulerLeft.lineTo(30, screenY);
                CTX.rulerLeft.stroke();
                if (isMajor) CTX.rulerLeft.fillText(y, 4, screenY + 10);
            }
        }
    };
})();

export { CanvasView };