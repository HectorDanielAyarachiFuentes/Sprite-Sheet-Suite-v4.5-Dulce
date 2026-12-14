// --- Módulo para la Detección Automática de Sprites ---
// Utiliza flood-fill con muestreo automático de color de fondo, filtrado de ruido,
// caché por huella de imagen y ejecución en Web Worker para no bloquear la UI.

/**
 * @typedef {Object} DetectionConfig
 * @property {number} tolerance - Tolerancia de color para detectar fondo (0-255)
 * @property {number} minSpriteSize - Tamaño mínimo de sprite en píxeles
 * @property {boolean} use8WayConnectivity - Usar conectividad 8-way en lugar de 4-way
 * @property {boolean} enableLogging - Habilitar logs de debug
 * @property {boolean} useWebWorker - Usar Web Worker para procesamiento paralelo
 * @property {boolean} enableCache - Habilitar cache inteligente
 * @property {boolean} forceRecalculation - Forzar recálculo ignorando cache
 * @property {boolean} enableNoiseReduction - Filtrar píxeles aislados antes del flood-fill
 * @property {number} noiseThreshold - Máximo de píxeles conectados considerados ruido
 */

/** @type {DetectionConfig} */
const DEFAULT_CONFIG = {
    tolerance: 10,
    minSpriteSize: 8,
    use8WayConnectivity: false,
    enableLogging: false,
    useWebWorker: true,
    enableCache: true,
    forceRecalculation: false,
    enableNoiseReduction: true,
    noiseThreshold: 2
};

// --- Caché por huella de contenido + configuración ---
const detectionCache = new Map();
const CACHE_MAX_SIZE = 10;

function hashString(str) {
    let hash = 2166136261;
    const len = str.length;
    const step = len > 16384 ? Math.floor(len / 4096) : 1;
    for (let i = 0; i < len; i += step) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    hash ^= len;
    return (hash >>> 0).toString(36);
}

function getCacheKey(imageElement, config) {
    const srcHash = hashString(imageElement.currentSrc || imageElement.src || '');
    const criticalConfig = {
        tolerance: config.tolerance,
        minSpriteSize: config.minSpriteSize,
        use8WayConnectivity: config.use8WayConnectivity,
        enableNoiseReduction: config.enableNoiseReduction,
        noiseThreshold: config.noiseThreshold
    };
    return `${imageElement.naturalWidth}x${imageElement.naturalHeight}_${srcHash}_${JSON.stringify(criticalConfig)}`;
}

function manageCacheSize() {
    if (detectionCache.size > CACHE_MAX_SIZE) {
        const firstKey = detectionCache.keys().next().value;
        detectionCache.delete(firstKey);
    }
}

// --- Web Worker para Procesamiento Paralelo ---
let detectionWorker = null;
let workerJobCounter = 0;
const pendingWorkerJobs = new Map();

function createDetectionWorker() {
    if (!detectionWorker && typeof window !== 'undefined' && window.Worker) {
        try {
            const workerCode = `
                self.onmessage = function(e) {
                    const { jobId, imageData, config } = e.data;
                    try {
                        const result = processImageData(imageData, config);
                        self.postMessage({ jobId, success: true, frames: result.frames, stats: result.stats });
                    } catch (error) {
                        self.postMessage({ jobId, success: false, error: error.message });
                    }
                };

                function colorsSimilar(color1, color2, tolerance) {
                    for (let i = 0; i < 4; i++) {
                        if (Math.abs(color1[i] - color2[i]) > tolerance) return false;
                    }
                    return true;
                }

                function detectBackgroundColor(data, w, h) {
                    const borderPixels = [];
                    const stepX = Math.max(1, Math.floor(w / 50));
                    const stepY = Math.max(1, Math.floor(h / 50));

                    for (let x = 0; x < w; x += stepX) {
                        const topIdx = x * 4;
                        const botIdx = ((h - 1) * w + x) * 4;
                        borderPixels.push([data[topIdx], data[topIdx + 1], data[topIdx + 2], data[topIdx + 3]]);
                        borderPixels.push([data[botIdx], data[botIdx + 1], data[botIdx + 2], data[botIdx + 3]]);
                    }
                    for (let y = 1; y < h - 1; y += stepY) {
                        const leftIdx = (y * w) * 4;
                        const rightIdx = (y * w + (w - 1)) * 4;
                        borderPixels.push([data[leftIdx], data[leftIdx + 1], data[leftIdx + 2], data[leftIdx + 3]]);
                        borderPixels.push([data[rightIdx], data[rightIdx + 1], data[rightIdx + 2], data[rightIdx + 3]]);
                    }

                    const colorCounts = {};
                    const tol = 5;
                    borderPixels.forEach(color => {
                        let found = false;
                        for (const key in colorCounts) {
                            const ec = key.split(',').map(Number);
                            if (colorsSimilar(color, ec, tol)) {
                                colorCounts[key]++;
                                found = true;
                                break;
                            }
                        }
                        if (!found) colorCounts[color.join(',')] = 1;
                    });

                    const mostCommonKey = Object.keys(colorCounts).reduce((a, b) =>
                        colorCounts[a] > colorCounts[b] ? a : b
                    );
                    return mostCommonKey.split(',').map(Number);
                }

                function isBackgroundColor(data, index, bgColor, tolerance) {
                    const r = data[index], g = data[index + 1], b = data[index + 2], a = data[index + 3];
                    if (a < 10) return true;
                    if (bgColor[3] < 10) return false;
                    const [bgR, bgG, bgB] = bgColor;
                    return (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB)) <= tolerance * 3;
                }

                function processImageData(imageData, config) {
                    const { width: w, height: h } = imageData;
                    const data = imageData.data;
                    const visited = new Uint8Array(w * h);
                    const frames = [];
                    let processedPixels = 0;

                    const bgColor = detectBackgroundColor(data, w, h);
                    const neighbors = config.use8WayConnectivity
                        ? [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]
                        : [[-1,0],[1,0],[0,-1],[0,1]];

                    for (let y = 0; y < h; y++) {
                        for (let x = 0; x < w; x++) {
                            const i = y * w + x;
                            if (visited[i] || isBackgroundColor(data, i * 4, bgColor, config.tolerance)) continue;

                            const queue = [x, y];
                            visited[i] = 1;
                            let head = 0;
                            let minX = x, minY = y, maxX = x, maxY = y;
                            let pixelCount = 1;

                            while (head < queue.length) {
                                const cx = queue[head++];
                                const cy = queue[head++];

                                if (cx < minX) minX = cx;
                                if (cy < minY) minY = cy;
                                if (cx > maxX) maxX = cx;
                                if (cy > maxY) maxY = cy;

                                for (const [dx, dy] of neighbors) {
                                    const nx = cx + dx;
                                    const ny = cy + dy;
                                    if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                                        const ni = ny * w + nx;
                                        if (!visited[ni] && !isBackgroundColor(data, ni * 4, bgColor, config.tolerance)) {
                                            visited[ni] = 1;
                                            queue.push(nx, ny);
                                            pixelCount++;
                                        }
                                    }
                                }
                            }

                            processedPixels += pixelCount;

                            if (pixelCount >= config.minSpriteSize) {
                                const newId = frames.length;
                                const rx = Math.max(0, minX - 1);
                                const ry = Math.max(0, minY - 1);
                                frames.push({
                                    id: newId,
                                    name: \`sprite_\${newId}\`,
                                    rect: {
                                        x: rx,
                                        y: ry,
                                        w: Math.min(w - rx, maxX - minX + 3),
                                        h: Math.min(h - ry, maxY - minY + 3)
                                    },
                                    type: 'simple'
                                });
                            }
                        }
                    }

                    return {
                        frames,
                        stats: { processedPixels, totalPixels: w * h }
                    };
                }
            `;

            const blob = new Blob([workerCode], { type: 'application/javascript' });
            const workerUrl = URL.createObjectURL(blob);
            detectionWorker = new Worker(workerUrl);
            URL.revokeObjectURL(workerUrl);

            detectionWorker.onmessage = function(e) {
                const { jobId, success, frames, stats, error } = e.data;
                const job = pendingWorkerJobs.get(jobId);
                if (!job) return;
                pendingWorkerJobs.delete(jobId);

                if (success) {
                    const processedFrames = filterNoisySprites(frames, job.config);
                    if (job.config.enableCache) {
                        const cacheKey = getCacheKey(job.imageElement, job.config);
                        detectionCache.set(cacheKey, processedFrames);
                        manageCacheSize();
                    }
                    if (job.config.enableLogging) {
                        const filteredCount = frames.length - processedFrames.length;
                        console.log(`✅ Detección Web Worker completada: ${processedFrames.length} sprites (filtrados ${filteredCount}).`, stats);
                    }
                    job.resolve(processedFrames);
                } else {
                    job.reject(new Error(`Error en Web Worker: ${error}`));
                }
            };

            detectionWorker.onerror = function(error) {
                console.warn('Error en Web Worker, usando fallback en hilo principal:', error);
                const jobs = Array.from(pendingWorkerJobs.values());
                pendingWorkerJobs.clear();
                detectionWorker.terminate();
                detectionWorker = null;

                jobs.forEach(job => {
                    floodFillAlgorithm(job.imageElement, job.config)
                        .then(result => job.resolve(filterNoisySprites(result, job.config)))
                        .catch(job.reject);
                });
            };
        } catch (error) {
            console.warn('Web Worker no disponible:', error);
            detectionWorker = null;
        }
    }
    return detectionWorker;
}

function applyNoiseReduction(data, w, h, bgColor, config) {
    if (!config.enableNoiseReduction) return;

    const threshold = config.noiseThreshold || 2;
    const visited = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (visited[i] || isBackgroundColor(data, i * 4, bgColor, config.tolerance)) continue;

            const queue = [x, y];
            visited[i] = 1;
            let head = 0;
            const component = [i];
            const neighbors = [[-1, 0], [1, 0], [0, -1], [0, 1]];

            while (head < queue.length) {
                const cx = queue[head++];
                const cy = queue[head++];
                for (const [dx, dy] of neighbors) {
                    const nx = cx + dx;
                    const ny = cy + dy;
                    if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                        const ni = ny * w + nx;
                        if (!visited[ni] && !isBackgroundColor(data, ni * 4, bgColor, config.tolerance)) {
                            visited[ni] = 1;
                            queue.push(nx, ny);
                            component.push(ni);
                        }
                    }
                }
            }

            if (component.length <= threshold) {
                for (const idx of component) {
                    const p = idx * 4;
                    data[p] = bgColor[0];
                    data[p + 1] = bgColor[1];
                    data[p + 2] = bgColor[2];
                    data[p + 3] = bgColor[3];
                }
            }
        }
    }
}

function floodFillAlgorithm(imageElement, config) {
    return new Promise((resolve, reject) => {
        try {
            validateInputs(imageElement, config);
            const finalConfig = { ...DEFAULT_CONFIG, ...config };

            const w = imageElement.naturalWidth;
            const h = imageElement.naturalHeight;
            if (w === 0 || h === 0) {
                resolve([]);
                return;
            }

            const tempCanvas = document.createElement('canvas');
            const tempCtx = tempCanvas.getContext('2d');
            tempCanvas.width = w;
            tempCanvas.height = h;
            tempCtx.drawImage(imageElement, 0, 0);

            const imageData = tempCtx.getImageData(0, 0, w, h);
            const data = imageData.data;
            const visited = new Uint8Array(w * h);

            const bgColor = detectBackgroundColor(data, w, h);
            if (finalConfig.enableNoiseReduction) {
                applyNoiseReduction(data, w, h, bgColor, finalConfig);
            }

            const newFrames = [];
            const neighbors = finalConfig.use8WayConnectivity
                ? [[-1,-1], [-1,0], [-1,1], [0,-1], [0,1], [1,-1], [1,0], [1,1]]
                : [[-1,0], [1,0], [0,-1], [0,1]];

            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const i = y * w + x;
                    if (visited[i] || isBackgroundColor(data, i * 4, bgColor, finalConfig.tolerance)) continue;

                    const queue = [x, y];
                    visited[i] = 1;
                    let head = 0;
                    let minX = x, minY = y, maxX = x, maxY = y;
                    let pixelCount = 1;

                    while (head < queue.length) {
                        const cx = queue[head++];
                        const cy = queue[head++];

                        if (cx < minX) minX = cx;
                        if (cy < minY) minY = cy;
                        if (cx > maxX) maxX = cx;
                        if (cy > maxY) maxY = cy;

                        for (const [dx, dy] of neighbors) {
                            const nx = cx + dx;
                            const ny = cy + dy;
                            if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                                const ni = ny * w + nx;
                                if (!visited[ni] && !isBackgroundColor(data, ni * 4, bgColor, finalConfig.tolerance)) {
                                    visited[ni] = 1;
                                    queue.push(nx, ny);
                                    pixelCount++;
                                }
                            }
                        }
                    }

                    if (pixelCount >= finalConfig.minSpriteSize) {
                        const newId = newFrames.length;
                        const rx = Math.max(0, minX - 1);
                        const ry = Math.max(0, minY - 1);
                        newFrames.push({
                            id: newId,
                            name: `sprite_${newId}`,
                            rect: {
                                x: rx,
                                y: ry,
                                w: Math.min(w - rx, maxX - minX + 3),
                                h: Math.min(h - ry, maxY - minY + 3)
                            },
                            type: 'simple'
                        });
                    }
                }
            }

            resolve(newFrames);
        } catch (error) {
            reject(new Error(`Error en detección floodFill: ${error.message}`));
        }
    });
}

function filterNoisySprites(frames, config) {
    if (frames.length < 2) return frames;

    const areas = frames.map(f => f.rect.w * f.rect.h).sort((a, b) => a - b);
    const mid = Math.floor(areas.length / 2);
    const medianArea = areas.length % 2 !== 0 ? areas[mid] : (areas[mid - 1] + areas[mid]) / 2;

    if (medianArea < 16) return frames;

    const noiseAreaThreshold = medianArea * 0.05;
    const filteredFrames = frames.filter(f => (f.rect.w * f.rect.h) >= noiseAreaThreshold);

    if (filteredFrames.length < frames.length * 0.2) {
        if (config.enableLogging) {
            console.log('El filtrado eliminaría demasiados sprites. Revirtiendo el filtro.');
        }
        return frames;
    }

    return filteredFrames;
}

/**
 * Detecta sprites automáticamente en una imagen.
 * @param {HTMLImageElement} imageElement - Elemento de imagen a procesar
 * @param {Partial<DetectionConfig>} config - Configuración opcional
 * @returns {Promise<Array>} Array de frames detectados
 */
export function detectSpritesFromImage(imageElement, config = {}) {
    return new Promise((resolve, reject) => {
        try {
            validateInputs(imageElement, config);
            const finalConfig = { ...DEFAULT_CONFIG, ...config };

            if (finalConfig.enableCache && !finalConfig.forceRecalculation) {
                const cacheKey = getCacheKey(imageElement, finalConfig);
                if (detectionCache.has(cacheKey)) {
                    resolve(detectionCache.get(cacheKey));
                    return;
                }
            }

            if (finalConfig.useWebWorker && typeof window !== 'undefined' && window.Worker) {
                processWithWebWorker(imageElement, finalConfig, resolve, reject);
            } else {
                floodFillAlgorithm(imageElement, finalConfig)
                    .then(result => {
                        const processedResult = filterNoisySprites(result, finalConfig);
                        if (finalConfig.enableCache) {
                            const cacheKey = getCacheKey(imageElement, finalConfig);
                            detectionCache.set(cacheKey, processedResult);
                            manageCacheSize();
                        }
                        resolve(processedResult);
                    })
                    .catch(reject);
            }
        } catch (error) {
            reject(new Error(`Error en detección de sprites: ${error.message}`));
        }
    });
}

function processWithWebWorker(imageElement, config, resolve, reject) {
    const worker = createDetectionWorker();

    if (!worker) {
        floodFillAlgorithm(imageElement, config)
            .then(result => resolve(filterNoisySprites(result, config)))
            .catch(reject);
        return;
    }

    const tempCanvas = document.createElement('canvas');
    const tempCtx = tempCanvas.getContext('2d');
    tempCanvas.width = imageElement.naturalWidth;
    tempCanvas.height = imageElement.naturalHeight;
    tempCtx.drawImage(imageElement, 0, 0);

    const imageData = tempCtx.getImageData(0, 0, tempCanvas.width, tempCanvas.height);
    const jobId = ++workerJobCounter;

    pendingWorkerJobs.set(jobId, { imageElement, config, resolve, reject });
    worker.postMessage({
        jobId,
        imageData: {
            data: imageData.data,
            width: imageData.width,
            height: imageData.height
        },
        config
    });
}

function validateInputs(imageElement, config) {
    if (!imageElement || !(imageElement instanceof HTMLImageElement)) {
        throw new Error('Se requiere un elemento de imagen válido');
    }
    if (!imageElement.complete) {
        throw new Error('La imagen debe estar completamente cargada');
    }
    if (config.tolerance !== undefined && (config.tolerance < 0 || config.tolerance > 255)) {
        throw new Error('La tolerancia debe estar entre 0 y 255');
    }
    if (config.minSpriteSize !== undefined && config.minSpriteSize < 1) {
        throw new Error('El tamaño mínimo de sprite debe ser al menos 1');
    }
}

function colorsSimilar(color1, color2, tolerance) {
    for (let i = 0; i < 4; i++) {
        if (Math.abs(color1[i] - color2[i]) > tolerance) return false;
    }
    return true;
}

function detectBackgroundColor(data, w, h) {
    const borderPixels = [];

    for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 50))) {
        const topIndex = x * 4;
        const bottomIndex = ((h - 1) * w + x) * 4;
        borderPixels.push([data[topIndex], data[topIndex + 1], data[topIndex + 2], data[topIndex + 3]]);
        borderPixels.push([data[bottomIndex], data[bottomIndex + 1], data[bottomIndex + 2], data[bottomIndex + 3]]);
    }

    for (let y = 1; y < h - 1; y += Math.max(1, Math.floor(h / 50))) {
        const leftIndex = (y * w) * 4;
        const rightIndex = (y * w + (w - 1)) * 4;
        borderPixels.push([data[leftIndex], data[leftIndex + 1], data[leftIndex + 2], data[leftIndex + 3]]);
        borderPixels.push([data[rightIndex], data[rightIndex + 1], data[rightIndex + 2], data[rightIndex + 3]]);
    }

    const colorCounts = {};
    const tolerance = 5;

    borderPixels.forEach(color => {
        let found = false;
        for (const key in colorCounts) {
            const existingColor = key.split(',').map(Number);
            if (colorsSimilar(color, existingColor, tolerance)) {
                colorCounts[key]++;
                found = true;
                break;
            }
        }
        if (!found) colorCounts[color.join(',')] = 1;
    });

    const mostCommonKey = Object.keys(colorCounts).reduce((a, b) =>
        colorCounts[a] > colorCounts[b] ? a : b
    );

    return mostCommonKey.split(',').map(Number);
}

function isBackgroundColor(data, index, bgColor, tolerance) {
    const r = data[index], g = data[index + 1], b = data[index + 2], a = data[index + 3];
    if (a < 10) return true;
    if (bgColor[3] < 10) return false;
    const [bgR, bgG, bgB] = bgColor;
    return (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB)) <= tolerance * 3;
}

export function clearDetectionCache() {
    detectionCache.clear();
}

export function getCacheInfo() {
    return {
        size: detectionCache.size,
        maxSize: CACHE_MAX_SIZE,
        keys: Array.from(detectionCache.keys())
    };
}

export { detectBackgroundColor, isBackgroundColor, validateInputs };
