// --- Módulo de Procesamiento de Imagen ---
// Encapsula operaciones destructivas sobre el sprite sheet: eliminación de fondo y re-empaquetado en parrilla.

import { DOM } from './1_dom.js';
import { AppState } from './2_appState.js';
import { UIManager } from './4_uiManager.js';
import { detectBackgroundColor, isBackgroundColor } from './spriteDetection.js';

export const ImageProcessor = {
    async removeBackground(app) {
        if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames primero (L)', 'warning'); return; }
        if (!DOM.imageDisplay.src || DOM.imageDisplay.naturalWidth === 0) {
            UIManager.showToast('No hay imagen cargada para procesar.', 'warning');
            return;
        }

        if (!confirm('Esta acción modificará la imagen permanentemente para esta sesión (puedes cambiar la imagen para revertir). ¿Deseas continuar?')) {
            return;
        }

        app.hideActivePopup();
        UIManager.showLoader('Eliminando fondo...');
        await new Promise(resolve => setTimeout(resolve, 50));

        try {
            const imageEl = DOM.imageDisplay;
            const w = imageEl.naturalWidth;
            const h = imageEl.naturalHeight;

            const tempCanvas = document.createElement('canvas');
            const tempCtx = tempCanvas.getContext('2d');
            tempCanvas.width = w;
            tempCanvas.height = h;
            tempCtx.drawImage(imageEl, 0, 0);

            const imageData = tempCtx.getImageData(0, 0, w, h);
            const data = imageData.data;

            const tolerance = parseInt(DOM.removeBgToleranceInput.value, 10) || 0;
            const intensity = DOM.removeBgSmoothIntensitySelect.value;
            const bgColor = detectBackgroundColor(data, w, h);

            for (let i = 0; i < data.length; i += 4) {
                if (isBackgroundColor(data, i, bgColor, tolerance)) {
                    data[i + 3] = 0;
                }
            }

            if (intensity !== 'none') {
                const presets = {
                    low: { colorBlendFactor: 0.3, alphaFeatherFactor: 0.25 },
                    medium: { colorBlendFactor: 0.5, alphaFeatherFactor: 0.5 },
                    high: { colorBlendFactor: 0.7, alphaFeatherFactor: 0.75 }
                };
                const { colorBlendFactor, alphaFeatherFactor } = presets[intensity] || presets.medium;

                const newData = new Uint8ClampedArray(data);
                const alphaThreshold = 10;

                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        const i = (y * w + x) * 4;
                        if (data[i + 3] <= alphaThreshold) continue;

                        let transparentNeighbors = 0;
                        let solidNeighborCount = 0;
                        let avgR = 0, avgG = 0, avgB = 0;

                        for (let dy = -1; dy <= 1; dy++) {
                            for (let dx = -1; dx <= 1; dx++) {
                                if (dx === 0 && dy === 0) continue;
                                const nx = x + dx;
                                const ny = y + dy;
                                if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                                    const ni = (ny * w + nx) * 4;
                                    if (data[ni + 3] < alphaThreshold) {
                                        transparentNeighbors++;
                                    } else {
                                        solidNeighborCount++;
                                        avgR += data[ni];
                                        avgG += data[ni + 1];
                                        avgB += data[ni + 2];
                                    }
                                }
                            }
                        }

                        if (transparentNeighbors > 0) {
                            if (solidNeighborCount > 0) {
                                const neighborR = avgR / solidNeighborCount;
                                const neighborG = avgG / solidNeighborCount;
                                const neighborB = avgB / solidNeighborCount;
                                newData[i]     = data[i]     * (1 - colorBlendFactor) + neighborR * colorBlendFactor;
                                newData[i + 1] = data[i + 1] * (1 - colorBlendFactor) + neighborG * colorBlendFactor;
                                newData[i + 2] = data[i + 2] * (1 - colorBlendFactor) + neighborB * colorBlendFactor;
                            }
                            const solidRatio = solidNeighborCount / (solidNeighborCount + transparentNeighbors);
                            newData[i + 3] = data[i + 3] * Math.pow(solidRatio, alphaFeatherFactor);
                        }
                    }
                }
                data.set(newData);
            }

            tempCtx.putImageData(imageData, 0, 0);

            app.isModifyingImage = true;
            app.isPixelEraserStroke = false;
            app.isSilentImageCommit = false;
            app.modificationMessage = 'Fondo eliminado con éxito.';
            DOM.imageDisplay.src = tempCanvas.toDataURL('image/png');
        } catch (error) {
            console.error('Error eliminando el fondo:', error);
            UIManager.showToast('Ocurrió un error al eliminar el fondo.', 'danger');
            app.isModifyingImage = false;
            UIManager.hideLoader();
        }
    },

    async trimSpritesheet(app) {
        if (AppState.isLocked) { UIManager.showToast('Desbloquea los frames primero (L)', 'warning'); return; }
        const allFrames = AppState.getFlattenedFrames();
        if (allFrames.length === 0) {
            UIManager.showToast('No hay frames definidos para re-empaquetar.', 'warning');
            return;
        }

        if (!confirm('¡ACCIÓN DESTRUCTIVA!\n\nEsto creará una nueva hoja de sprites organizando todos los frames en una parrilla. Cada frame se alineará en una celda de tamaño uniforme para evitar saltos en animaciones. Se perderá la estructura de grupos y clips. La nueva imagen se descargará y reemplazará a la actual.\n\n¿Deseas continuar?')) {
            return;
        }

        UIManager.showLoader('Organizando sprites en parrilla...');
        await new Promise(resolve => setTimeout(resolve, 50));

        try {
            const maxWidth = Math.max(...allFrames.map(f => f.rect.w));
            const maxHeight = Math.max(...allFrames.map(f => f.rect.h));

            const margin = 5;
            const cellWidth = maxWidth + margin * 2;
            const cellHeight = maxHeight + margin * 2;
            const numFrames = allFrames.length;

            const cols = Math.ceil(Math.sqrt(numFrames * (cellHeight / cellWidth)));
            const rows = Math.ceil(numFrames / cols);

            const newWidth = cols * cellWidth;
            const newHeight = rows * cellHeight;
            if (newWidth <= 0 || newHeight <= 0) throw new Error('El área de la nueva parrilla es inválida.');

            const tempCanvas = document.createElement('canvas');
            tempCanvas.width = newWidth;
            tempCanvas.height = newHeight;
            const tempCtx = tempCanvas.getContext('2d');
            tempCtx.imageSmoothingEnabled = false;
            const newFrames = [];

            allFrames.forEach((originalFrame, index) => {
                const gridX = index % cols;
                const gridY = Math.floor(index / cols);

                const drawX = (gridX * cellWidth) + margin + ((maxWidth - originalFrame.rect.w) / 2);
                const drawY = (gridY * cellHeight) + margin + (maxHeight - originalFrame.rect.h);

                tempCtx.drawImage(
                    DOM.imageDisplay,
                    originalFrame.rect.x, originalFrame.rect.y, originalFrame.rect.w, originalFrame.rect.h,
                    drawX, drawY, originalFrame.rect.w, originalFrame.rect.h
                );

                newFrames.push({
                    id: index,
                    name: originalFrame.name,
                    rect: {
                        x: gridX * cellWidth,
                        y: gridY * cellHeight,
                        w: cellWidth,
                        h: cellHeight
                    },
                    type: 'simple'
                });
            });

            const newImageURL = tempCanvas.toDataURL('image/png');
            const newFileName = `gridded_${AppState.currentFileName}`;
            const link = document.createElement('a');
            link.href = newImageURL;
            link.download = newFileName;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);

            AppState.frames = newFrames;
            AppState.clips = [];
            AppState.activeClipId = null;
            AppState.selectedFrameId = null;
            AppState.selectedSubFrameId = null;
            AppState.subFrameOffsets = {};
            AppState.selectedSlice = null;

            app.isModifyingImage = true;
            app.isPixelEraserStroke = false;
            app.isSilentImageCommit = false;
            app.modificationMessage = 'Hoja de sprites reorganizada en una parrilla. La nueva imagen se ha descargado y ahora se usa en la aplicación.';
            AppState.currentFileName = newFileName;
            DOM.imageDisplay.src = newImageURL;
        } catch (error) {
            console.error('Error reorganizando la hoja de sprites:', error);
            UIManager.showToast('Ocurrió un error al reorganizar la imagen.', 'danger');
            UIManager.hideLoader();
        }
    }
};
