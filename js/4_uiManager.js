// --- Módulo de la Interfaz de Usuario ---
// Gestiona todas las actualizaciones del DOM que no son del canvas.

import { DOM } from './1_dom.js';
import { AppState } from './2_appState.js';
import { HistoryManager } from './3_historyManager.js';

const UIManager = (() => {
    const escHtml = (t) => String(t)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    return {
        highlightSyntax(str, lang) {
            if (lang === 'json') {
                return escHtml(str).replace(
                    /(&quot;(?:\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\&])*?&quot;(\s*:)?)|([{}[\](),:])/g,
                    (match, strToken, isKey, punct) => {
                        if (strToken) {
                            return isKey
                                ? `<span class="token-key">${strToken.slice(0, -1)}</span>:`
                                : `<span class="token-string">${strToken}</span>`;
                        }
                        if (punct) return `<span class="token-punctuation">${punct}</span>`;
                        return match;
                    }
                );
            }
            if (lang === 'html') {
                return escHtml(str).replace(
                    /(&lt;\/?)([a-zA-Z0-9-]+)|([a-z-]+)=(&quot;.*?&quot;)/g,
                    (match, lt, tag, attr, val) => {
                        if (tag) return `${lt}<span class="token-tag">${tag}</span>`;
                        if (attr) return `<span class="token-attr-name">${attr}</span>=<span class="token-attr-value">${val}</span>`;
                        return match;
                    }
                );
            }
            if (lang === 'css') {
                return escHtml(str).replace(
                    /(\/\*[\s\S]*?\*\/)|(@[a-zA-Z-]+)|([a-zA-Z-]+)(?=\s*:)|(\.(?:stage|sprite)|body|h1)/g,
                    (match, comment, atRule, prop, sel) => {
                        if (comment) return `<span class="token-comment">${comment}</span>`;
                        if (atRule || sel) return `<span class="token-selector">${match}</span>`;
                        if (prop) return `<span class="token-property">${prop}</span>`;
                        return match;
                    }
                );
            }
            return escHtml(str);
        },
        showToast(message, type = 'success') {
            DOM.toast.textContent = message;
            DOM.toast.style.backgroundColor = `var(--${type})`;
            DOM.toast.style.bottom = '20px';
            setTimeout(() => { DOM.toast.style.bottom = '-100px'; }, 2500);
        },
        showLoader(message = "Procesando...") {
            DOM.loadingOverlay.querySelector('p').textContent = message;
            DOM.loadingOverlay.classList.remove('hidden');
        },
        hideLoader() {
            DOM.loadingOverlay.classList.add('hidden');
        },
        setControlsEnabled(enabled) {
            DOM.allControls.forEach(el => {
                if (el.closest?.('#welcome-screen, #tutorial-modal, #frame-interpolator-modal')) return;
                el.disabled = !enabled;
            });
            HistoryManager.updateButtons();
        },
        updateFramesList() {
            DOM.framesList.innerHTML = '';
            const activeClip = AppState.getActiveClip();
            const allFrames = AppState.getFlattenedFrames();
            if (allFrames.length === 0) {
                DOM.framesList.innerHTML = `<li style="text-align:center; padding:10px;">No hay frames definidos.</li>`;
                return;
            };
            allFrames.forEach(f => {
                const li = document.createElement('li');
                const isChecked = activeClip?.frameIds.includes(f.id);
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = !!isChecked;
                cb.dataset.frameId = f.id;
                li.appendChild(cb);
                li.appendChild(document.createTextNode(` F${f.id}: ${f.name} (${f.rect.w}x${f.rect.h})`));
                DOM.framesList.appendChild(li);
            });
        },
        updateClipsSelect() {
            const prevId = AppState.activeClipId;
            DOM.clipsSelect.innerHTML = '';

            // --- CORRECCIÓN --- Se rompe el bucle infinito aquí
            // Si hay frames pero no clips, crea uno directamente en el estado.
            if (AppState.clips.length === 0 && AppState.getFlattenedFrames().length > 0) {
                const allFrames = AppState.getFlattenedFrames();
                const defaultClip = { id: Date.now(), name: "Animación Automática", frameIds: allFrames.map(f => f.id) };
                AppState.clips.push(defaultClip);
                AppState.activeClipId = defaultClip.id;
            }

            AppState.clips.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.id;
                opt.textContent = c.name;
                DOM.clipsSelect.appendChild(opt);
            });

            if (AppState.clips.find(c => c.id === prevId)) {
                DOM.clipsSelect.value = prevId;
            } else if (AppState.clips.length > 0) {
                DOM.clipsSelect.value = AppState.clips[0].id;
            }

            AppState.activeClipId = DOM.clipsSelect.value ? parseInt(DOM.clipsSelect.value) : null;
            if (!AppState.activeClipId && AppState.clips.length > 0) {
                AppState.activeClipId = AppState.clips[0].id;
            }

            const animFramesExist = AppState.getAnimationFrames().length > 0;
            DOM.playPauseButton.disabled = !animFramesExist;
            DOM.firstFrameButton.disabled = !animFramesExist;
            DOM.lastFrameButton.disabled = !animFramesExist;
            DOM.fpsSlider.disabled = !animFramesExist;
            DOM.fpsValue.textContent = DOM.fpsSlider.value;
        },
        getJsonString(format) {
            let out;
            const framesData = AppState.getFlattenedFrames();
            // --- CORRECCIÓN: Se actualiza la versión en los metadatos ---
            const meta = {
                app: "Sprite Sheet Suite v4.5",
                image: AppState.currentFileName,
                size: { w: DOM.canvas.width, h: DOM.canvas.height },
                clips: AppState.clips.map(c => ({ name: c.name, frames: c.frameIds }))
            };
            switch (format) {
                case 'phaser3':
                    // --- CORRECCIÓN: Se añade el 'pivot' para los offsets y se corrige la estructura ---
                    out = { frames: framesData.reduce((acc, f) => { 
                        acc[f.name] = { 
                            frame: f.rect, 
                            spriteSourceSize: { x: 0, y: 0, w: f.rect.w, h: f.rect.h }, 
                            sourceSize: { w: f.rect.w, h: f.rect.h },
                            pivot: { x: f.offset.x / f.rect.w, y: f.offset.y / f.rect.h }
                        }; 
                        return acc; 
                    }, {}), meta };
                    break;
                case 'godot':
                    // --- CORRECCIÓN: Se simplifica y se añade el 'offset' directamente ---
                     out = { frames: framesData.reduce((acc, f) => { 
                         acc[f.name] = { frame: f.rect, offset: f.offset }; 
                         return acc; 
                    }, {}), meta };
                    break;
                default:
                    // --- MEJORA: Se limpia el formato por defecto ---
                    out = { meta, frames: framesData.map(f => ({ name: f.name, rect: f.rect, offset: f.offset })) };
                    break;
            }
            return JSON.stringify(out, null, 2);
        },
        updateJsonOutput() {
            const format = DOM.jsonFormatSelect.value;
            const jsonString = this.getJsonString(format);
            DOM.jsonOutput.innerHTML = this.highlightSyntax(jsonString, 'json');
            DOM.jsonLineNumbers.innerHTML = Array.from({ length: jsonString.split('\n').length }, (_, i) => `<span>${i+1}</span>`).join('');
        },
        updateGifDimensions() {
            if (!DOM.gifAspectRatioLock.checked) return;
            const aspectRatio = AppState.getAnimationAspectRatio();
            if (aspectRatio <= 0) return;

            const currentWidth = parseInt(DOM.gifWidthInput.value, 10);
            if (!isNaN(currentWidth) && currentWidth > 0) {
                const newHeight = Math.round(currentWidth / aspectRatio);
                if (newHeight > 0) DOM.gifHeightInput.value = newHeight;
            }
        },
        updateAll() {
            this.updateClipsSelect();
            this.updateFramesList();
            this.updateJsonOutput();
            this.updateSubFramePanel();
            this.updateGifDimensions();
            if (DOM.documentTitle) {
                DOM.documentTitle.textContent = `${AppState.currentFileName} @ ${Math.round(AppState.zoomLevel * 100)}%`;
            }
            HistoryManager.updateButtons();
    },
    updateSubFramePanel() {
        const subFrameId = AppState.selectedSubFrameId;
        if (!subFrameId) {
            DOM.subframePropsPanel.hidden = true;
            return;
        }

        const subFrame = AppState.getFlattenedFrames().find(f => f.id === subFrameId);
        if (!subFrame) {
            DOM.subframePropsPanel.hidden = true;
            return;
        }

        DOM.subframePropsPanel.hidden = false;
        DOM.subframePropsPanel.open = true;
        DOM.subframeIdDisplay.textContent = `Editando: ${subFrame.name}`;
        DOM.subframeOffsetXInput.value = subFrame.offset.x;
        DOM.subframeOffsetYInput.value = subFrame.offset.y;
        }
};
})();

export { UIManager };