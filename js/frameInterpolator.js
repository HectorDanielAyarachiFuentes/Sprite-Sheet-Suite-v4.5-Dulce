// --- Módulo de Interpolación de Frames 100% en Navegador ---
// Genera frames intermedios (Pixel Motion, Smear de acción y Smooth Flow)
// usando un Web Worker con estimación de movimiento por bloques, ajuste de paleta
// y soporte de Onion Skinning + retoque pixel-perfect en vivo.

import { DOM } from './1_dom.js';
import { AppState } from './2_appState.js';
import { UIManager } from './4_uiManager.js';

/**
 * Núcleo puro y autocontenido de interpolación (ejecutable tanto en Web Worker como en hilo principal / Node).
 * @param {Uint8ClampedArray} dataA
 * @param {Uint8ClampedArray} dataB
 * @param {number} w
 * @param {number} h
 * @param {Object} options
 * @returns {Uint8ClampedArray}
 */
export function runInterpolationKernel(dataA, dataB, w, h, options = {}) {
    const mode = options.mode || 'pixelMotion';
    const t = Math.max(0.05, Math.min(0.95, options.t ?? 0.5));
    const snapPalette = options.snapPalette !== undefined ? options.snapPalette : mode === 'pixelMotion';
    const hardAlpha = options.hardAlpha !== undefined ? options.hardAlpha : mode !== 'smoothFlow';

    const out = new Uint8ClampedArray(w * h * 4);
    if (w <= 0 || h <= 0) return out;

    // Detecta máscara de figura tanto en sprites transparentes RGBA como en hojas con fondo sólido
    const buildFgMask = (buf) => {
        const mask = new Uint8Array(w * h);
        let transparentCount = 0;
        for (let i = 0; i < w * h; i++) {
            if (buf[i * 4 + 3] < 25) transparentCount++;
        }
        if (transparentCount > w * h * 0.05) {
            for (let i = 0; i < w * h; i++) mask[i] = buf[i * 4 + 3] >= 25 ? 1 : 0;
            return mask;
        }
        const counts = new Map();
        const sample = (x, y) => {
            const idx = (y * w + x) * 4;
            const k = (buf[idx] << 16) | (buf[idx + 1] << 8) | buf[idx + 2];
            counts.set(k, (counts.get(k) || 0) + 1);
        };
        for (let x = 0; x < w; x++) { sample(x, 0); sample(x, h - 1); }
        for (let y = 0; y < h; y++) { sample(0, y); sample(w - 1, y); }
        let bgKey = 0, bestC = -1;
        for (const [k, c] of counts.entries()) {
            if (c > bestC) { bestC = c; bgKey = k; }
        }
        const br = (bgKey >> 16) & 255, bg = (bgKey >> 8) & 255, bb = bgKey & 255;
        for (let i = 0; i < w * h; i++) {
            const p = i * 4;
            const d = Math.abs(buf[p] - br) + Math.abs(buf[p + 1] - bg) + Math.abs(buf[p + 2] - bb);
            mask[i] = d > 45 ? 1 : 0;
        }
        return mask;
    };

    const fgA = buildFgMask(dataA);
    const fgB = buildFgMask(dataB);

    // Extrae paleta global de TODA la imagen (sin truncar en las filas superiores)
    const extractPalette = (buf1, buf2) => {
        const seen = new Set();
        const exact = [];
        let exactOverflow = false;
        const collectExact = (buf) => {
            for (let i = 0; i < buf.length; i += 4) {
                if (buf[i + 3] < 160) continue;
                const key = (buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2];
                if (!seen.has(key)) {
                    seen.add(key);
                    exact.push([buf[i], buf[i + 1], buf[i + 2]]);
                    if (exact.length > 256) { exactOverflow = true; return; }
                }
            }
        };
        collectExact(buf1);
        if (!exactOverflow) collectExact(buf2);
        if (!exactOverflow && exact.length > 0) return exact;

        const buildBins = (shift) => {
            const bins = new Map();
            const addBuf = (buf) => {
                for (let i = 0; i < buf.length; i += 4) {
                    if (buf[i + 3] < 128) continue;
                    const r = buf[i], g = buf[i + 1], b = buf[i + 2];
                    const key = ((r >> shift) << 16) | ((g >> shift) << 8) | (b >> shift);
                    let entry = bins.get(key);
                    if (!entry) {
                        entry = [r, g, b, 1];
                        bins.set(key, entry);
                    } else {
                        entry[0] += r; entry[1] += g; entry[2] += b; entry[3] += 1;
                    }
                }
            };
            addBuf(buf1);
            addBuf(buf2);
            return bins;
        };

        let bins = buildBins(3);
        if (bins.size > 256) bins = buildBins(4);
        if (bins.size > 256) bins = buildBins(5);

        const sorted = Array.from(bins.values()).sort((a, b) => b[3] - a[3]).slice(0, 256);
        return sorted.map(([sr, sg, sb, cnt]) => [
            Math.round(sr / cnt),
            Math.round(sg / cnt),
            Math.round(sb / cnt)
        ]);
    };

    const nearestPaletteColor = (r, g, b, palette) => {
        if (!palette.length) return [r, g, b];
        let best = palette[0], bestDist = Infinity;
        for (let i = 0; i < palette.length; i++) {
            const p = palette[i];
            const dr = r - p[0], dg = g - p[1], db = b - p[2];
            const dist = dr * dr + dg * dg + db * db;
            if (dist < bestDist) {
                bestDist = dist; best = p;
                if (dist === 0) break;
            }
        }
        return best;
    };

    const blurRgba = (src, bw, bh, passes) => {
        let a = new Float32Array(src), b = new Float32Array(src.length);
        for (let pass = 0; pass < passes; pass++) {
            for (let y = 0; y < bh; y++) {
                for (let x = 0; x < bw; x++) {
                    let sr = 0, sg = 0, sb = 0, sa = 0, cnt = 0;
                    for (let oy = -1; oy <= 1; oy++) {
                        const ny = y + oy; if (ny < 0 || ny >= bh) continue;
                        for (let ox = -1; ox <= 1; ox++) {
                            const nx = x + ox; if (nx < 0 || nx >= bw) continue;
                            const ni = (ny * bw + nx) * 4;
                            sr += a[ni]; sg += a[ni + 1]; sb += a[ni + 2]; sa += a[ni + 3];
                            cnt++;
                        }
                    }
                    const oi = (y * bw + x) * 4;
                    b[oi] = sr / cnt; b[oi + 1] = sg / cnt; b[oi + 2] = sb / cnt; b[oi + 3] = sa / cnt;
                }
            }
            const tmp = a; a = b; b = tmp;
        }
        return a;
    };

    const downRgba = (src, bw, bh) => {
        const nw = Math.max(1, Math.ceil(bw / 2)), nh = Math.max(1, Math.ceil(bh / 2));
        const dst = new Float32Array(nw * nh * 4);
        for (let y = 0; y < nh; y++) {
            for (let x = 0; x < nw; x++) {
                let sr = 0, sg = 0, sb = 0, sa = 0, cnt = 0;
                for (let oy = 0; oy < 2; oy++) {
                    const sy = y * 2 + oy; if (sy >= bh) continue;
                    for (let ox = 0; ox < 2; ox++) {
                        const sx = x * 2 + ox; if (sx >= bw) continue;
                        const si = (sy * bw + sx) * 4;
                        sr += src[si]; sg += src[si + 1]; sb += src[si + 2]; sa += src[si + 3];
                        cnt++;
                    }
                }
                const di = (y * nw + x) * 4;
                dst[di] = sr / cnt; dst[di + 1] = sg / cnt; dst[di + 2] = sb / cnt; dst[di + 3] = sa / cnt;
            }
        }
        return { w: nw, h: nh, data: dst };
    };

    // Limita la pirámide base a <=192px para mantener rapidez en sprites HD
    let flowScale = 1;
    let baseW = w, baseH = h;
    while (Math.max(baseW, baseH) > 192) {
        flowScale *= 2;
        baseW = Math.max(1, Math.ceil(baseW / 2));
        baseH = Math.max(1, Math.ceil(baseH / 2));
    }

    const buildBaseFeatures = (buf, fgMask) => {
        const cur = new Float32Array(w * h * 4);
        for (let i = 0; i < w * h; i++) {
            const p = i * 4;
            cur[p] = buf[p]; cur[p + 1] = buf[p + 1]; cur[p + 2] = buf[p + 2];
            cur[p + 3] = fgMask[i] ? 255 : 0;
        }
        let lvl = { w, h, data: cur };
        let steps = Math.round(Math.log2(flowScale));
        while (steps-- > 0) {
            lvl = downRgba(lvl.data, lvl.w, lvl.h);
        }
        const l0 = { w: lvl.w, h: lvl.h, data: blurRgba(lvl.data, lvl.w, lvl.h, 2) };
        const l1 = downRgba(l0.data, l0.w, l0.h);
        l1.data = blurRgba(l1.data, l1.w, l1.h, 1);
        const l2 = downRgba(l1.data, l1.w, l1.h);
        l2.data = blurRgba(l2.data, l2.w, l2.h, 1);
        return [l0, l1, l2];
    };

    const centroid = (fg) => {
        let sx = 0, sy = 0, sw = 0;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (fg[y * w + x]) { sx += x; sy += y; sw++; }
            }
        }
        return sw > 0 ? [sx / sw, sy / sw] : [w / 2, h / 2];
    };

    // Suavizado elástico sin arrastre hacia cero desde el fondo + dilatación de bordes
    const smoothAndDilateField = (vx, vy, conf, lw, lh, smoothIters, dilateIters) => {
        let curX = new Float32Array(vx), curY = new Float32Array(vy);
        let curC = new Float32Array(conf);
        let nextX = new Float32Array(vx.length), nextY = new Float32Array(vy.length);
        let nextC = new Float32Array(conf.length);

        for (let it = 0; it < smoothIters; it++) {
            for (let y = 0; y < lh; y++) {
                for (let x = 0; x < lw; x++) {
                    const i = y * lw + x;
                    if (curC[i] <= 0) {
                        nextX[i] = 0; nextY[i] = 0; nextC[i] = 0;
                        continue;
                    }
                    let sx = curX[i] * curC[i] * 0.5;
                    let sy = curY[i] * curC[i] * 0.5;
                    let sw = curC[i] * 0.5;
                    for (let oy = -1; oy <= 1; oy++) {
                        const ny = y + oy; if (ny < 0 || ny >= lh) continue;
                        for (let ox = -1; ox <= 1; ox++) {
                            const nx = x + ox; if (nx < 0 || nx >= lw || (ox === 0 && oy === 0)) continue;
                            const ni = ny * lw + nx;
                            if (curC[ni] > 0) {
                                sx += curX[ni] * curC[ni];
                                sy += curY[ni] * curC[ni];
                                sw += curC[ni];
                            }
                        }
                    }
                    nextX[i] = sw > 0 ? sx / sw : curX[i];
                    nextY[i] = sw > 0 ? sy / sw : curY[i];
                    nextC[i] = curC[i];
                }
            }
            [curX, nextX] = [nextX, curX];
            [curY, nextY] = [nextY, curY];
        }

        for (let d = 0; d < dilateIters; d++) {
            nextX.set(curX); nextY.set(curY); nextC.set(curC);
            for (let y = 0; y < lh; y++) {
                for (let x = 0; x < lw; x++) {
                    const i = y * lw + x;
                    if (curC[i] > 0) continue;
                    let sx = 0, sy = 0, cnt = 0;
                    for (let oy = -1; oy <= 1; oy++) {
                        const ny = y + oy; if (ny < 0 || ny >= lh) continue;
                        for (let ox = -1; ox <= 1; ox++) {
                            const nx = x + ox; if (nx < 0 || nx >= lw) continue;
                            const ni = ny * lw + nx;
                            if (curC[ni] > 0) { sx += curX[ni]; sy += curY[ni]; cnt++; }
                        }
                    }
                    if (cnt > 0) {
                        nextX[i] = sx / cnt;
                        nextY[i] = sy / cnt;
                        nextC[i] = 0.4;
                    }
                }
            }
            [curX, nextX] = [nextX, curX];
            [curY, nextY] = [nextY, curY];
            [curC, nextC] = [nextC, curC];
        }
        return [curX, curY, curC];
    };

    const estimatePyramidFlow = (pyrA, pyrB, gDxBase, gDyBase) => {
        let prevVx = null, prevVy = null, prevW = 0, prevH = 0;

        for (let lvl = 2; lvl >= 0; lvl--) {
            const a = pyrA[lvl], b = pyrB[lvl];
            const lw = a.w, lh = a.h;
            const vx = new Float32Array(lw * lh);
            const vy = new Float32Array(lw * lh);
            const conf = new Float32Array(lw * lh);
            const scale = 1 << lvl;

            for (let y = 0; y < lh; y++) {
                for (let x = 0; x < lw; x++) {
                    const i = y * lw + x;
                    if (prevVx) {
                        const px = Math.min(prevW - 1, Math.floor(x / 2));
                        const py = Math.min(prevH - 1, Math.floor(y / 2));
                        const pi = py * prevW + px;
                        vx[i] = prevVx[pi] * 2;
                        vy[i] = prevVy[pi] * 2;
                    } else {
                        vx[i] = gDxBase / scale;
                        vy[i] = gDyBase / scale;
                    }
                }
            }

            const searchR = lvl === 2 ? 7 : lvl === 1 ? 3 : 2;
            const patchR = 2;
            const step = lvl === 0 ? 2 : 1;

            const patchErr = (cx, cy, dx, dy) => {
                let err = 0, cnt = 0;
                for (let oy = -patchR; oy <= patchR; oy++) {
                    const sy = cy + oy, ty = Math.round(sy + dy);
                    for (let ox = -patchR; ox <= patchR; ox++) {
                        const sx = cx + ox, tx = Math.round(sx + dx);
                        const si = (sy >= 0 && sy < lh && sx >= 0 && sx < lw) ? (sy * lw + sx) * 4 : -1;
                        const ti = (ty >= 0 && ty < lh && tx >= 0 && tx < lw) ? (ty * lw + tx) * 4 : -1;
                        const sa = si >= 0 ? a.data[si + 3] : 0;
                        const ta = ti >= 0 ? b.data[ti + 3] : 0;
                        if (sa < 10 && ta < 10) continue;
                        const sr = si >= 0 ? a.data[si] : 0, sg = si >= 0 ? a.data[si + 1] : 0, sb = si >= 0 ? a.data[si + 2] : 0;
                        const tr = ti >= 0 ? b.data[ti] : 0, tg = ti >= 0 ? b.data[ti + 1] : 0, tb = ti >= 0 ? b.data[ti + 2] : 0;
                        const cDiff = (sa > 15 && ta > 15)
                            ? (Math.abs(sr - tr) + Math.abs(sg - tg) + Math.abs(sb - tb)) * 0.65
                            : 140;
                        err += cDiff + Math.abs(sa - ta) * 1.8;
                        cnt++;
                    }
                }
                return cnt > 0 ? err / cnt : 9999;
            };

            for (let y = 0; y < lh; y += step) {
                for (let x = 0; x < lw; x += step) {
                    const i = y * lw + x;
                    if (a.data[i * 4 + 3] < 15) continue;

                    const baseVx = Math.round(vx[i]);
                    const baseVy = Math.round(vy[i]);
                    let bestDx = baseVx, bestDy = baseVy;
                    let bestErr = patchErr(x, y, baseVx, baseVy);

                    for (let dy = -searchR; dy <= searchR; dy++) {
                        for (let dx = -searchR; dx <= searchR; dx++) {
                            if (dx === 0 && dy === 0) continue;
                            const candDx = baseVx + dx, candDy = baseVy + dy;
                            const reg = (Math.abs(dx) + Math.abs(dy)) * (lvl === 2 ? 1.3 : 2.6);
                            const err = patchErr(x, y, candDx, candDy) + reg;
                            if (err < bestErr) {
                                bestErr = err; bestDx = candDx; bestDy = candDy;
                            }
                        }
                    }

                    const cVal = 1.0 / (1.0 + bestErr * 0.02);
                    if (step === 2) {
                        for (let oy = 0; oy < 2 && y + oy < lh; oy++) {
                            for (let ox = 0; ox < 2 && x + ox < lw; ox++) {
                                const ni = (y + oy) * lw + (x + ox);
                                vx[ni] = bestDx; vy[ni] = bestDy; conf[ni] = cVal;
                            }
                        }
                    } else {
                        vx[i] = bestDx; vy[i] = bestDy; conf[i] = cVal;
                    }
                }
            }

            const smoothIters = lvl === 2 ? 14 : lvl === 1 ? 10 : 8;
            const dilateIters = lvl === 2 ? 3 : lvl === 1 ? 4 : 5;
            [prevVx, prevVy] = smoothAndDilateField(vx, vy, conf, lw, lh, smoothIters, dilateIters);
            prevW = lw; prevH = lh;
        }
        return { vx: prevVx, vy: prevVy, w: prevW, h: prevH };
    };

    const sampleBilinear = (buf, x, y) => {
        const x0 = Math.floor(x), y0 = Math.floor(y);
        const fx = x - x0, fy = y - y0;
        const get = (px, py) => {
            if (px < 0 || px >= w || py < 0 || py >= h) return [0, 0, 0, 0];
            const idx = (py * w + px) * 4;
            return [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]];
        };
        const p00 = get(x0, y0), p10 = get(x0 + 1, y0);
        const p01 = get(x0, y0 + 1), p11 = get(x0 + 1, y0 + 1);
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy, w11 = fx * fy;
        const a = p00[3] * w00 + p10[3] * w10 + p01[3] * w01 + p11[3] * w11;
        if (a < 1) return [0, 0, 0, 0];
        const r = (p00[0] * p00[3] * w00 + p10[0] * p10[3] * w10 + p01[0] * p01[3] * w01 + p11[0] * p11[3] * w11) / a;
        const g = (p00[1] * p00[3] * w00 + p10[1] * p10[3] * w10 + p01[1] * p01[3] * w01 + p11[1] * p11[3] * w11) / a;
        const b = (p00[2] * p00[3] * w00 + p10[2] * p10[3] * w10 + p01[2] * p01[3] * w01 + p11[2] * p11[3] * w11) / a;
        return [r, g, b, a];
    };

    const sampleNearest = (buf, x, y) => {
        const ix = Math.round(x), iy = Math.round(y);
        if (ix < 0 || ix >= w || iy < 0 || iy >= h) return [0, 0, 0, 0];
        const idx = (iy * w + ix) * 4;
        return [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]];
    };

    const [cxA, cyA] = centroid(fgA);
    const [cxB, cyB] = centroid(fgB);
    const gDxBase = (cxB - cxA) / flowScale;
    const gDyBase = (cyB - cyA) / flowScale;

    const pyrA = buildBaseFeatures(dataA, fgA);
    const pyrB = buildBaseFeatures(dataB, fgB);
    const fw = pyrA[0].w, fh = pyrA[0].h;
    const flowAB = estimatePyramidFlow(pyrA, pyrB, gDxBase, gDyBase);
    const flowBA = estimatePyramidFlow(pyrB, pyrA, -gDxBase, -gDyBase);

    const midVxBase = new Float32Array(fw * fh);
    const midVyBase = new Float32Array(fw * fh);
    const midWBase = new Float32Array(fw * fh);
    const aBase = pyrA[0].data, bBase = pyrB[0].data;

    for (let y = 0; y < fh; y++) {
        for (let x = 0; x < fw; x++) {
            const idx = y * fw + x;
            if (aBase[idx * 4 + 3] >= 30) {
                const vx = flowAB.vx[idx], vy = flowAB.vy[idx];
                const mx = Math.round(x + t * vx), my = Math.round(y + t * vy);
                if (mx >= 0 && mx < fw && my >= 0 && my < fh) {
                    const mi = my * fw + mx;
                    midVxBase[mi] += vx; midVyBase[mi] += vy; midWBase[mi] += 1;
                }
            }
            if (bBase[idx * 4 + 3] >= 30) {
                const bx = flowBA.vx[idx], by = flowBA.vy[idx];
                const mx = Math.round(x + (1 - t) * bx), my = Math.round(y + (1 - t) * by);
                if (mx >= 0 && mx < fw && my >= 0 && my < fh) {
                    const mi = my * fw + mx;
                    midVxBase[mi] += -bx; midVyBase[mi] += -by; midWBase[mi] += 1;
                }
            }
        }
    }
    for (let i = 0; i < fw * fh; i++) {
        if (midWBase[i] > 0) {
            midVxBase[i] /= midWBase[i]; midVyBase[i] /= midWBase[i]; midWBase[i] = 1;
        }
    }

    const [smoothBaseVx, smoothBaseVy] = smoothAndDilateField(midVxBase, midVyBase, midWBase, fw, fh, 10, 6);

    const sampleFlow = (arr, fx, fy) => {
        const x0 = Math.max(0, Math.min(fw - 1, Math.floor(fx)));
        const y0 = Math.max(0, Math.min(fh - 1, Math.floor(fy)));
        const x1 = Math.min(fw - 1, x0 + 1), y1 = Math.min(fh - 1, y0 + 1);
        const rx = fx - x0, ry = fy - y0;
        const v00 = arr[y0 * fw + x0], v10 = arr[y0 * fw + x1];
        const v01 = arr[y1 * fw + x0], v11 = arr[y1 * fw + x1];
        return (v00 * (1 - rx) + v10 * rx) * (1 - ry) + (v01 * (1 - rx) + v11 * rx) * ry;
    };

    const palette = snapPalette ? extractPalette(dataA, dataB) : [];
    const sampler = mode === 'smoothFlow' ? sampleBilinear : sampleNearest;

    for (let y = 0; y < h; y++) {
        const fy = flowScale === 1 ? y : Math.min(fh - 1, y / flowScale);
        for (let x = 0; x < w; x++) {
            const mi = y * w + x;
            const fx = flowScale === 1 ? x : Math.min(fw - 1, x / flowScale);
            const vx = flowScale === 1 ? smoothBaseVx[mi] : sampleFlow(smoothBaseVx, fx, fy) * flowScale;
            const vy = flowScale === 1 ? smoothBaseVy[mi] : sampleFlow(smoothBaseVy, fx, fy) * flowScale;

            const pA = sampler(dataA, x - t * vx, y - t * vy);
            const pB = sampler(dataB, x + (1 - t) * vx, y + (1 - t) * vy);

            if (mode === 'smear') {
                const speed = Math.hypot(vx, vy);
                const alphaMix = pA[3] * (1 - t) + pB[3] * t;
                let r = 0, g = 0, b = 0, a = 0;
                if (alphaMix >= 132) {
                    const hasA = pA[3] >= 60, hasB = pB[3] >= 60;
                    if (hasA && hasB) {
                        const cd = Math.abs(pA[0] - pB[0]) + Math.abs(pA[1] - pB[1]) + Math.abs(pA[2] - pB[2]);
                        [r, g, b] = cd > 45 ? (t <= 0.5 ? pA : pB) : [pA[0] * (1 - t) + pB[0] * t, pA[1] * (1 - t) + pB[1] * t, pA[2] * (1 - t) + pB[2] * t];
                    } else {
                        [r, g, b] = hasA ? pA : pB;
                    }
                    a = 255;
                } else if (speed >= 4.5 && (y % 2 === 0)) {
                    const trA = sampleNearest(dataA, x - t * 0.55 * vx, y - t * 0.55 * vy);
                    const trB = sampleNearest(dataB, x + (1 - t) * 0.55 * vx, y + (1 - t) * 0.55 * vy);
                    const pick = t <= 0.5 ? (trA[3] >= 165 ? trA : trB) : (trB[3] >= 165 ? trB : trA);
                    if (pick[3] >= 165) {
                        [r, g, b] = pick;
                        a = hardAlpha ? 255 : 210;
                    }
                }
                if (a > 0) {
                    if (snapPalette && palette.length) [r, g, b] = nearestPaletteColor(r, g, b, palette);
                    const oi = mi * 4;
                    out[oi] = Math.round(r); out[oi + 1] = Math.round(g); out[oi + 2] = Math.round(b); out[oi + 3] = hardAlpha ? 255 : a;
                }
                continue;
            }

            const hasA = pA[3] >= 30, hasB = pB[3] >= 30;
            if (!hasA && !hasB) continue;

            const alphaMix = pA[3] * (1 - t) + pB[3] * t;
            if (hardAlpha && alphaMix < 132) continue;

            let r = 0, g = 0, b = 0;
            if (hasA && hasB) {
                if (mode === 'pixelMotion') {
                    const colorDiff = Math.abs(pA[0] - pB[0]) + Math.abs(pA[1] - pB[1]) + Math.abs(pA[2] - pB[2]);
                    if (colorDiff > 42) {
                        [r, g, b] = t <= 0.5 ? pA : pB;
                    } else {
                        const wA = (1 - t) * pA[3], wB = t * pB[3], wSum = wA + wB || 1;
                        r = (pA[0] * wA + pB[0] * wB) / wSum;
                        g = (pA[1] * wA + pB[1] * wB) / wSum;
                        b = (pA[2] * wA + pB[2] * wB) / wSum;
                    }
                } else {
                    const wA = (1 - t) * pA[3], wB = t * pB[3], wSum = wA + wB || 1;
                    r = (pA[0] * wA + pB[0] * wB) / wSum;
                    g = (pA[1] * wA + pB[1] * wB) / wSum;
                    b = (pA[2] * wA + pB[2] * wB) / wSum;
                }
            } else {
                [r, g, b] = hasA ? pA : pB;
            }

            if (snapPalette && palette.length) [r, g, b] = nearestPaletteColor(r, g, b, palette);

            let finalA;
            if (hardAlpha) {
                finalA = 255;
            } else if (hasA && hasB) {
                finalA = Math.round(Math.max(0, Math.min(255, alphaMix)));
            } else {
                const s = Math.max(0, Math.min(1, (alphaMix - 122) / 52));
                const smooth = s * s * (3 - 2 * s);
                finalA = Math.round(Math.max(0, Math.min(255, alphaMix * smooth)));
            }

            if (finalA > 0) {
                const oi = mi * 4;
                out[oi] = Math.round(r); out[oi + 1] = Math.round(g); out[oi + 2] = Math.round(b); out[oi + 3] = finalA;
            }
        }
    }

    // Limpieza morfológica 1 pasada para sellar microporos y quitar píxeles aislados de 1px
    if (hardAlpha) {
        const cleaned = new Uint8ClampedArray(out);
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const oi = (y * w + x) * 4;
                const isSolid = out[oi + 3] > 0;
                let solidNeighbors = 0, sr = 0, sg = 0, sb = 0;
                for (let oy = -1; oy <= 1; oy++) {
                    for (let ox = -1; ox <= 1; ox++) {
                        if (ox === 0 && oy === 0) continue;
                        const ni = ((y + oy) * w + (x + ox)) * 4;
                        if (out[ni + 3] > 0) { solidNeighbors++; sr += out[ni]; sg += out[ni + 1]; sb += out[ni + 2]; }
                    }
                }
                if (!isSolid && solidNeighbors >= 6) {
                    let mr = sr / solidNeighbors, mg = sg / solidNeighbors, mb = sb / solidNeighbors;
                    if (snapPalette && palette.length) [mr, mg, mb] = nearestPaletteColor(mr, mg, mb, palette);
                    cleaned[oi] = Math.round(mr); cleaned[oi + 1] = Math.round(mg); cleaned[oi + 2] = Math.round(mb); cleaned[oi + 3] = 255;
                } else if (isSolid && solidNeighbors <= 1) {
                    cleaned[oi + 3] = 0;
                }
            }
        }
        return cleaned;
    }

    return out;
}

// --- Pool de Web Workers (paraleliza lotes sin congelar la UI) ---
const interpWorkerPool = [];
const interpWorkerQueue = [];
let interpJobCounter = 0;

function createInterpolatorWorker() {
    if (typeof window === 'undefined' || !window.Worker) return null;
    try {
        const workerSrc = `
            const runInterpolationKernel = ${runInterpolationKernel.toString()};
            self.onmessage = function(e) {
                const { jobId, bufferA, bufferB, width, height, options } = e.data;
                try {
                    const dataA = new Uint8ClampedArray(bufferA);
                    const dataB = new Uint8ClampedArray(bufferB);
                    const result = runInterpolationKernel(dataA, dataB, width, height, options);
                    self.postMessage({ jobId, success: true, resultBuffer: result.buffer }, [result.buffer]);
                } catch (err) {
                    self.postMessage({ jobId, success: false, error: err.message });
                }
            };
        `;
        const blob = new Blob([workerSrc], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        const worker = new Worker(url);
        URL.revokeObjectURL(url);
        const slot = { worker, busy: false, activeJob: null };

        worker.onmessage = (e) => {
            const { jobId, success, resultBuffer, error } = e.data;
            const job = slot.activeJob;
            slot.busy = false;
            slot.activeJob = null;
            if (job && job.jobId === jobId) {
                if (success) job.resolve(new Uint8ClampedArray(resultBuffer));
                else job.reject(new Error(error));
            }
            pumpWorkerQueue();
        };

        worker.onerror = (err) => {
            console.warn('Error en Worker de interpolación, usando hilo principal:', err);
            const failedJob = slot.activeJob;
            slot.busy = false;
            slot.activeJob = null;
            const idx = interpWorkerPool.indexOf(slot);
            if (idx >= 0) interpWorkerPool.splice(idx, 1);
            try { worker.terminate(); } catch (_) {}
            if (failedJob) {
                try {
                    failedJob.resolve(runInterpolationKernel(failedJob.dataA, failedJob.dataB, failedJob.w, failedJob.h, failedJob.options));
                } catch (fallbackErr) {
                    failedJob.reject(fallbackErr);
                }
            }
            pumpWorkerQueue();
        };

        return slot;
    } catch (err) {
        console.warn('Worker de interpolación no disponible:', err);
        return null;
    }
}

function pumpWorkerQueue() {
    if (interpWorkerQueue.length === 0) return;
    const targetPoolSize = typeof navigator !== 'undefined'
        ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2))
        : 1;

    while (interpWorkerQueue.length > 0) {
        let freeSlot = interpWorkerPool.find(s => !s.busy);
        if (!freeSlot && interpWorkerPool.length < targetPoolSize) {
            freeSlot = createInterpolatorWorker();
            if (freeSlot) interpWorkerPool.push(freeSlot);
        }
        if (!freeSlot) {
            if (interpWorkerPool.length === 0) {
                const job = interpWorkerQueue.shift();
                try {
                    job.resolve(runInterpolationKernel(job.dataA, job.dataB, job.w, job.h, job.options));
                } catch (err) {
                    job.reject(err);
                }
                continue;
            }
            break;
        }
        const job = interpWorkerQueue.shift();
        freeSlot.busy = true;
        freeSlot.activeJob = job;
        const copyA = new Uint8ClampedArray(job.dataA);
        const copyB = new Uint8ClampedArray(job.dataB);
        freeSlot.worker.postMessage(
            { jobId: job.jobId, bufferA: copyA.buffer, bufferB: copyB.buffer, width: job.w, height: job.h, options: job.options },
            [copyA.buffer, copyB.buffer]
        );
    }
}

function interpolateAsync(dataA, dataB, w, h, options) {
    if (typeof window === 'undefined' || !window.Worker) {
        return Promise.resolve(runInterpolationKernel(dataA, dataB, w, h, options));
    }
    return new Promise((resolve, reject) => {
        interpWorkerQueue.push({
            jobId: ++interpJobCounter,
            dataA,
            dataB,
            w,
            h,
            options,
            resolve,
            reject
        });
        pumpWorkerQueue();
    });
}

/**
 * Construye una secuencia ordenada e intercalada (A -> intermedio -> B -> ...) y remapea clips/IDs.
 * Pura y reutilizable tanto en UI como en tests.
 */
export function buildInterleavedSequence(allFrames, candidates, slots, clips = [], activeClipId = null) {
    const slotsByCandidate = new Map();
    const slotsByFrameId = new Map();
    slots.forEach(s => {
        if (s.afterCandidateIdx !== undefined && s.afterCandidateIdx !== null) {
            if (!slotsByCandidate.has(s.afterCandidateIdx)) slotsByCandidate.set(s.afterCandidateIdx, []);
            slotsByCandidate.get(s.afterCandidateIdx).push(s);
        } else if (s.afterFrameId !== undefined) {
            if (!slotsByFrameId.has(s.afterFrameId)) slotsByFrameId.set(s.afterFrameId, []);
            slotsByFrameId.get(s.afterFrameId).push(s);
        }
    });

    const orderedItems = [];
    const placedIds = new Set();
    const activeSequenceRefs = [];

    const candidateSource = candidates.length > 0 ? candidates : allFrames;
    candidateSource.forEach((cand, cIdx) => {
        if (!placedIds.has(cand.id)) {
            placedIds.add(cand.id);
            orderedItems.push({ kind: 'existing', frame: cand });
        }
        activeSequenceRefs.push({ kind: 'existingRef', oldId: cand.id });

        const candSlots = slotsByCandidate.get(cIdx) || slotsByFrameId.get(cand.id) || [];
        candSlots.forEach(slot => {
            orderedItems.push({ kind: 'generated', slot });
            activeSequenceRefs.push({ kind: 'generatedRef', slot });
        });
    });

    // Conservar cualquier frame que no formara parte del clip activo
    allFrames.forEach(f => {
        if (!placedIds.has(f.id)) {
            placedIds.add(f.id);
            orderedItems.push({ kind: 'existing', frame: f });
        }
    });

    const oldToNewId = new Map();
    const slotToNewId = new Map();
    orderedItems.forEach((entry, idx) => {
        const newId = String(idx);
        if (entry.kind === 'existing') oldToNewId.set(String(entry.frame.id), newId);
        else slotToNewId.set(entry.slot, newId);
    });

    const remappedClips = clips.map(clip => {
        if (clip.id === activeClipId) {
            return {
                ...clip,
                frameIds: activeSequenceRefs
                    .map(ref => (ref.kind === 'generatedRef' ? slotToNewId.get(ref.slot) : oldToNewId.get(String(ref.oldId))))
                    .filter(Boolean)
            };
        }
        return {
            ...clip,
            frameIds: (clip.frameIds || []).map(fid => oldToNewId.get(String(fid))).filter(Boolean)
        };
    });

    return { orderedItems, oldToNewId, slotToNewId, remappedClips };
}

/**
 * Calcula posiciones limpias en parrilla (izquierda->derecha, arriba->abajo) alineando columnas y filas.
 */
export function computePackedGridLayout(sizes, preferredCols = 0, slotsInsertedCount = 1, pad = 4, margin = 2) {
    const count = sizes.length;
    if (count === 0) return { sheetW: 1, sheetH: 1, rects: [], cols: 1, rows: 1 };

    const avgW = sizes.reduce((s, d) => s + Math.max(1, d.w), 0) / count;
    const avgH = sizes.reduce((s, d) => s + Math.max(1, d.h), 0) / count;
    const squareCols = Math.ceil(Math.sqrt(count * (avgH / Math.max(1, avgW))));
    const keepCols = slotsInsertedCount <= 2 && preferredCols >= 2 && count <= Math.max(24, preferredCols * 12);
    const cols = keepCols
        ? Math.min(count, preferredCols)
        : Math.max(1, Math.min(count, Math.max(preferredCols || 1, Math.min(12, squareCols))));
    const rows = Math.ceil(count / cols);

    const colWidths = new Array(cols).fill(1);
    const rowHeights = new Array(rows).fill(1);
    sizes.forEach((sz, idx) => {
        const c = idx % cols;
        const r = Math.floor(idx / cols);
        colWidths[c] = Math.max(colWidths[c], sz.w);
        rowHeights[r] = Math.max(rowHeights[r], sz.h);
    });

    const colX = new Array(cols).fill(margin);
    for (let c = 1; c < cols; c++) colX[c] = colX[c - 1] + colWidths[c - 1] + pad;

    const rowY = new Array(rows).fill(margin);
    for (let r = 1; r < rows; r++) rowY[r] = rowY[r - 1] + rowHeights[r - 1] + pad;

    const sheetW = colX[cols - 1] + colWidths[cols - 1] + margin;
    const sheetH = rowY[rows - 1] + rowHeights[rows - 1] + margin;

    const rects = sizes.map((sz, idx) => {
        const c = idx % cols;
        const r = Math.floor(idx / cols);
        return {
            x: colX[c] + Math.floor((colWidths[c] - sz.w) / 2),
            y: rowY[r] + (rowHeights[r] - sz.h),
            w: sz.w,
            h: sz.h
        };
    });

    return { sheetW, sheetH, rects, cols, rows };
}

// --- Controlador del Modal de Interpolación ---
export const FrameInterpolator = {
    app: null,
    isOpen: false,
    scope: 'batch', // 'batch' | 'single'
    runToken: 0,
    canvasW: 0,
    canvasH: 0,
    offsetAnchor: { x: 0, y: 0 },
    frameAData: null,
    frameBData: null,
    generatedCanvas: null,
    generatedCtx: null,
    undoHistory: [],
    batchSlots: [],
    selectedBatchIdx: 0,
    previewOrigFrames: [],
    previewSmoothFrames: [],
    previewStageW: 1,
    previewStageH: 1,
    previewEpoch: 0,
    previewAnimId: null,
    activeTool: 'view', // 'view' | 'pencil' | 'eyedropper' | 'eraser'
    activeColor: '#7aa2f7',
    isDrawing: false,
    lastDrawPixel: null,
    paletteColors: [],

    init(app) {
        this.app = app;
        this.generatedCanvas = document.createElement('canvas');
        this.generatedCtx = this.generatedCanvas.getContext('2d');
        this.setupEventListeners();
    },

    setupEventListeners() {
        DOM.interpolatorToolButton?.addEventListener('click', () => this.openModal());
        DOM.inspectorInterpolatorBtn?.addEventListener('click', () => this.openModal());
        DOM.openInterpolatorBtn?.addEventListener('click', () => this.openModal());

        DOM.closeInterpolatorModalBtn?.addEventListener('click', () => this.closeModal());
        DOM.cancelInterpolatorBtn?.addEventListener('click', () => this.closeModal());
        DOM.interpolatorModal?.addEventListener('click', (e) => {
            if (e.target === DOM.interpolatorModal) this.closeModal();
        });

        document.querySelectorAll('[data-interp-scope]').forEach(tab => {
            tab.addEventListener('click', () => {
                this.setScope(tab.dataset.interpScope);
            });
        });

        DOM.interpSwapBtn?.addEventListener('click', () => {
            const valA = DOM.interpFrameASelect.value;
            DOM.interpFrameASelect.value = DOM.interpFrameBSelect.value;
            DOM.interpFrameBSelect.value = valA;
            this.regenerate();
        });

        [
            DOM.interpFrameASelect,
            DOM.interpFrameBSelect,
            DOM.interpBatchDensitySelect,
            DOM.interpBatchLoopCheckbox,
            DOM.interpAlgorithmSelect,
            DOM.interpPaletteSnapCheckbox,
            DOM.interpHardAlphaCheckbox
        ].forEach(el => el?.addEventListener('change', () => {
            if (el === DOM.interpAlgorithmSelect) {
                const mode = DOM.interpAlgorithmSelect.value;
                if (mode === 'smoothFlow') {
                    DOM.interpPaletteSnapCheckbox.checked = false;
                    DOM.interpHardAlphaCheckbox.checked = false;
                } else {
                    DOM.interpPaletteSnapCheckbox.checked = true;
                    DOM.interpHardAlphaCheckbox.checked = true;
                }
            }
            this.regenerate();
        }));

        DOM.interpTRange?.addEventListener('input', (e) => {
            if (DOM.interpTValue) DOM.interpTValue.textContent = `${Math.round(parseFloat(e.target.value) * 100)}%`;
        });
        DOM.interpTRange?.addEventListener('change', () => this.regenerate());

        DOM.interpOnionSkinCheckbox?.addEventListener('change', () => this.drawEditorCanvas());
        DOM.interpGenerateBtn?.addEventListener('click', () => this.regenerate());
        DOM.interpUndoStrokeBtn?.addEventListener('click', () => this.undoLocalDraw());
        DOM.interpApplyBtn?.addEventListener('click', () => this.commitToSpriteSheet());

        DOM.interpColorInput?.addEventListener('input', (e) => {
            this.activeColor = e.target.value;
        });

        document.querySelectorAll('[data-interp-tool]').forEach(btn => {
            btn.addEventListener('click', () => {
                this.setEditTool(btn.dataset.interpTool);
            });
        });

        const canvas = DOM.interpEditorCanvas;
        if (canvas) {
            canvas.addEventListener('mousedown', (e) => this.handleCanvasDown(e));
            window.addEventListener('mousemove', (e) => {
                if (this.isOpen && this.isDrawing) this.handleCanvasMove(e);
            });
            window.addEventListener('mouseup', () => {
                if (this.isDrawing) {
                    this.isDrawing = false;
                    this.lastDrawPixel = null;
                }
            });
        }
    },

    setScope(scope) {
        this.scope = scope === 'single' ? 'single' : 'batch';
        document.querySelectorAll('[data-interp-scope]').forEach(tab => {
            const active = tab.dataset.interpScope === this.scope;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', String(active));
        });

        const isBatch = this.scope === 'batch';
        DOM.interpBatchBar?.classList.toggle('hidden', !isBatch);
        DOM.interpSingleFields?.classList.toggle('hidden', isBatch);
        DOM.interpTRangeWrap?.classList.toggle('hidden', isBatch);
        DOM.interpBatchStrip?.classList.toggle('hidden', !isBatch);
        if (DOM.interpGenerateBtn) {
            DOM.interpGenerateBtn.textContent = isBatch ? '↻ Regenerar Todo' : '↻ Regenerar';
        }
        this.updateApplyButtonLabel();
        if (this.isOpen) this.regenerate();
    },

    updateApplyButtonLabel() {
        if (!DOM.interpApplyBtn) return;
        if (this.scope === 'batch') {
            const count = this.batchSlots.length;
            DOM.interpApplyBtn.textContent = count > 0
                ? `⚡ Insertar ${count} Frames en su Lugar`
                : '⚡ Completar e Insertar en Orden';
        } else {
            DOM.interpApplyBtn.textContent = '✦ Insertar entre A y B';
        }
    },

    setEditTool(tool) {
        this.activeTool = tool;
        document.querySelectorAll('[data-interp-tool]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.interpTool === tool);
        });
        if (DOM.interpEditorCanvas) {
            DOM.interpEditorCanvas.style.cursor = tool === 'view' ? 'default' : 'crosshair';
        }
    },

    getCandidateFrames() {
        const animFrames = AppState.getAnimationFrames();
        const allFrames = AppState.getFlattenedFrames();
        return animFrames.length >= 2 ? animFrames : allFrames;
    },

    openModal() {
        const frames = this.getCandidateFrames();
        if (frames.length < 2) {
            UIManager.showToast('Necesitas al menos 2 frames definidos para interpolar un intermedio.', 'warning');
            return;
        }
        if (!DOM.imageDisplay.complete || DOM.imageDisplay.naturalWidth === 0) {
            UIManager.showToast('Carga un sprite sheet primero.', 'warning');
            return;
        }

        const populateSelect = (selectEl, defaultIdx) => {
            selectEl.innerHTML = '';
            frames.forEach((f, idx) => {
                const opt = document.createElement('option');
                opt.value = f.id;
                opt.textContent = `F${f.id}: ${f.name} (${f.rect.w}×${f.rect.h})`;
                if (idx === defaultIdx) opt.selected = true;
                selectEl.appendChild(opt);
            });
        };

        let idxA = 0;
        if (AppState.selectedSubFrameId) {
            const found = frames.findIndex(f => f.id === AppState.selectedSubFrameId);
            if (found >= 0 && found < frames.length - 1) idxA = found;
        }
        const idxB = Math.min(idxA + 1, frames.length - 1);

        populateSelect(DOM.interpFrameASelect, idxA);
        populateSelect(DOM.interpFrameBSelect, idxB);

        this.isOpen = true;
        this.setEditTool('view');
        DOM.interpolatorModal.classList.remove('hidden');
        this.setScope(this.scope || 'batch');
        this.startLoopPreview();
    },

    closeModal() {
        this.runToken++;
        this.isOpen = false;
        this.isDrawing = false;
        cancelAnimationFrame(this.previewAnimId);
        this.batchSlots = [];
        this.previewOrigFrames = [];
        this.previewSmoothFrames = [];
        this.frameAData = null;
        this.frameBData = null;
        if (DOM.interpBatchStrip) DOM.interpBatchStrip.innerHTML = '';
        DOM.interpolatorModal.classList.add('hidden');
    },

    extractAlignedPair(frameA, frameB) {
        const minX = Math.min(-frameA.offset.x, -frameB.offset.x);
        const minY = Math.min(-frameA.offset.y, -frameB.offset.y);
        const maxX = Math.max(-frameA.offset.x + frameA.rect.w, -frameB.offset.x + frameB.rect.w);
        const maxY = Math.max(-frameA.offset.y + frameA.rect.h, -frameB.offset.y + frameB.rect.h);

        const canvasW = Math.max(1, Math.round(maxX - minX));
        const canvasH = Math.max(1, Math.round(maxY - minY));
        const offsetAnchor = { x: -minX, y: -minY };

        const extract = (frame) => {
            const c = document.createElement('canvas');
            c.width = canvasW;
            c.height = canvasH;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.imageSmoothingEnabled = false;
            const dx = Math.round(-frame.offset.x - minX);
            const dy = Math.round(-frame.offset.y - minY);
            ctx.drawImage(
                DOM.imageDisplay,
                frame.rect.x, frame.rect.y, frame.rect.w, frame.rect.h,
                dx, dy, frame.rect.w, frame.rect.h
            );
            return ctx.getImageData(0, 0, canvasW, canvasH);
        };

        return {
            canvasW,
            canvasH,
            offsetAnchor,
            frameAData: extract(frameA),
            frameBData: extract(frameB)
        };
    },

    getKernelOptions(tOverride) {
        const mode = DOM.interpAlgorithmSelect?.value || 'pixelMotion';
        return {
            mode,
            t: tOverride !== undefined ? tOverride : (parseFloat(DOM.interpTRange?.value) || 0.5),
            snapPalette: DOM.interpPaletteSnapCheckbox ? DOM.interpPaletteSnapCheckbox.checked : true,
            hardAlpha: DOM.interpHardAlphaCheckbox ? DOM.interpHardAlphaCheckbox.checked : true
        };
    },

    async regenerate() {
        if (!this.isOpen) return;
        const token = ++this.runToken;
        if (this.scope === 'batch') {
            await this.generateBatchSequence(token);
        } else {
            await this.generateSinglePreview(token);
        }
    },

    async generateSinglePreview(token) {
        const frames = this.getCandidateFrames();
        const frameA = frames.find(f => f.id === DOM.interpFrameASelect.value) || frames[0];
        const frameB = frames.find(f => f.id === DOM.interpFrameBSelect.value) || frames[1];
        if (!frameA || !frameB) return;

        DOM.interpProgressWrap?.classList.add('hidden');
        const aligned = this.extractAlignedPair(frameA, frameB);
        this.canvasW = aligned.canvasW;
        this.canvasH = aligned.canvasH;
        this.offsetAnchor = aligned.offsetAnchor;
        this.frameAData = aligned.frameAData;
        this.frameBData = aligned.frameBData;
        this.buildPaletteSwatches(this.frameAData.data, this.frameBData.data);

        if (DOM.interpEditorTitle) {
            DOM.interpEditorTitle.textContent = `Intermedio F${frameA.id} → F${frameB.id} (Retoque)`;
        }
        if (DOM.interpStatusText) DOM.interpStatusText.textContent = 'Calculando flujo óptico en Web Worker…';

        try {
            const t0 = performance.now();
            const resultPixels = await interpolateAsync(
                this.frameAData.data,
                this.frameBData.data,
                this.canvasW,
                this.canvasH,
                this.getKernelOptions()
            );
            if (token !== this.runToken || !this.isOpen) return;
            const elapsed = Math.round(performance.now() - t0);

            this.generatedCanvas.width = this.canvasW;
            this.generatedCanvas.height = this.canvasH;
            this.generatedCtx.putImageData(new ImageData(resultPixels, this.canvasW, this.canvasH), 0, 0);

            this.undoHistory = [this.generatedCtx.getImageData(0, 0, this.canvasW, this.canvasH)];
            if (DOM.interpUndoStrokeBtn) DOM.interpUndoStrokeBtn.disabled = true;

            if (DOM.interpStatusText) {
                DOM.interpStatusText.textContent = `Frame ${this.canvasW}×${this.canvasH}px generado en ${elapsed} ms (se insertará entre F${frameA.id} y F${frameB.id})`;
            }
            this.drawEditorCanvas();
            this.rebuildLiveComparisonCache();
        } catch (err) {
            console.error('Error interpolando frames:', err);
            UIManager.showToast('Error al generar frame intermedio.', 'danger');
        }
    },

    async generateBatchSequence(token) {
        const candidates = this.getCandidateFrames();
        if (candidates.length < 2) return;

        const density = Math.max(1, parseInt(DOM.interpBatchDensitySelect?.value || '1', 10));
        const loopCycle = Boolean(DOM.interpBatchLoopCheckbox?.checked);
        const tSteps = density === 2 ? [1 / 3, 2 / 3] : [0.5];

        const pairTasks = [];
        const pairCount = loopCycle ? candidates.length : candidates.length - 1;
        for (let i = 0; i < pairCount; i++) {
            const fA = candidates[i];
            const fB = candidates[(i + 1) % candidates.length];
            const aligned = this.extractAlignedPair(fA, fB);
            tSteps.forEach((tVal, stepIdx) => {
                pairTasks.push({
                    afterCandidateIdx: i,
                    afterFrameId: fA.id,
                    beforeFrameId: fB.id,
                    frameA: fA,
                    frameB: fB,
                    tVal,
                    stepIdx,
                    name: density === 1 ? `${fA.name}_mid` : `${fA.name}_m${stepIdx + 1}`,
                    aligned
                });
            });
        }

        this.batchSlots = [];
        this.selectedBatchIdx = 0;
        this.updateApplyButtonLabel();
        if (DOM.interpBatchStrip) DOM.interpBatchStrip.innerHTML = '';
        DOM.interpProgressWrap?.classList.remove('hidden');
        if (DOM.interpProgressFill) DOM.interpProgressFill.style.width = '2%';

        const total = pairTasks.length;
        let doneCount = 0;
        const tStart = performance.now();
        if (DOM.interpStatusText) {
            DOM.interpStatusText.textContent = `Generando 0/${total} transiciones en paralelo…`;
        }

        const results = new Array(total);
        try {
            await Promise.all(pairTasks.map(async (task, idx) => {
                const pixels = await interpolateAsync(
                    task.aligned.frameAData.data,
                    task.aligned.frameBData.data,
                    task.aligned.canvasW,
                    task.aligned.canvasH,
                    this.getKernelOptions(task.tVal)
                );
                if (token !== this.runToken || !this.isOpen) return;

                const slotCanvas = document.createElement('canvas');
                slotCanvas.width = task.aligned.canvasW;
                slotCanvas.height = task.aligned.canvasH;
                slotCanvas.getContext('2d').putImageData(
                    new ImageData(pixels, task.aligned.canvasW, task.aligned.canvasH),
                    0,
                    0
                );

                results[idx] = {
                    afterCandidateIdx: task.afterCandidateIdx,
                    afterFrameId: task.afterFrameId,
                    beforeFrameId: task.beforeFrameId,
                    frameA: task.frameA,
                    frameB: task.frameB,
                    tVal: task.tVal,
                    name: task.name,
                    canvas: slotCanvas,
                    offset: { ...task.aligned.offsetAnchor },
                    frameAData: task.aligned.frameAData,
                    frameBData: task.aligned.frameBData
                };

                doneCount++;
                if (DOM.interpProgressFill) {
                    DOM.interpProgressFill.style.width = `${Math.round((doneCount / total) * 100)}%`;
                }
                if (DOM.interpStatusText) {
                    DOM.interpStatusText.textContent = `Generando ${doneCount}/${total} transiciones…`;
                }
            }));
        } catch (err) {
            console.error('Error en lote de interpolación:', err);
            UIManager.showToast('Error al generar secuencia intermedia.', 'danger');
            return;
        }

        if (token !== this.runToken || !this.isOpen) return;

        this.batchSlots = results.filter(Boolean);
        const totalMs = Math.round(performance.now() - tStart);
        this.renderBatchStrip();
        this.selectBatchSlot(0);
        this.updateApplyButtonLabel();
        this.rebuildLiveComparisonCache();

        if (DOM.interpStatusText) {
            const finalCount = candidates.length + this.batchSlots.length;
            DOM.interpStatusText.textContent = `✔ ${this.batchSlots.length} huecos completados (${candidates.length} → ${finalCount} frames) en ${totalMs} ms`;
        }
    },

    renderBatchStrip() {
        const strip = DOM.interpBatchStrip;
        if (!strip) return;
        strip.innerHTML = '';
        this.batchSlots.forEach((slot, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `interp-batch-chip${idx === this.selectedBatchIdx ? ' active' : ''}`;
            btn.title = `Entre F${slot.afterFrameId} → F${slot.beforeFrameId} (${Math.round(slot.tVal * 100)}%)`;

            const thumb = document.createElement('canvas');
            const scale = Math.min(34 / slot.canvas.width, 28 / slot.canvas.height);
            thumb.width = Math.max(8, Math.round(slot.canvas.width * scale));
            thumb.height = Math.max(8, Math.round(slot.canvas.height * scale));
            const tctx = thumb.getContext('2d');
            tctx.imageSmoothingEnabled = false;
            tctx.drawImage(slot.canvas, 0, 0, thumb.width, thumb.height);

            const label = document.createElement('span');
            label.textContent = `F${slot.afterFrameId}★`;

            btn.appendChild(thumb);
            btn.appendChild(label);
            btn.addEventListener('click', () => this.selectBatchSlot(idx));
            strip.appendChild(btn);
        });
    },

    selectBatchSlot(idx) {
        if (idx < 0 || idx >= this.batchSlots.length) return;
        this.selectedBatchIdx = idx;
        const slot = this.batchSlots[idx];

        this.canvasW = slot.canvas.width;
        this.canvasH = slot.canvas.height;
        this.offsetAnchor = { ...slot.offset };
        this.frameAData = slot.frameAData;
        this.frameBData = slot.frameBData;

        this.generatedCanvas.width = this.canvasW;
        this.generatedCanvas.height = this.canvasH;
        this.generatedCtx.clearRect(0, 0, this.canvasW, this.canvasH);
        this.generatedCtx.drawImage(slot.canvas, 0, 0);

        this.undoHistory = [this.generatedCtx.getImageData(0, 0, this.canvasW, this.canvasH)];
        if (DOM.interpUndoStrokeBtn) DOM.interpUndoStrokeBtn.disabled = true;

        this.buildPaletteSwatches(slot.frameAData.data, slot.frameBData.data);
        if (DOM.interpEditorTitle) {
            DOM.interpEditorTitle.textContent = `Slot ${idx + 1}/${this.batchSlots.length}: F${slot.afterFrameId} → ★ → F${slot.beforeFrameId}`;
        }
        DOM.interpBatchStrip?.querySelectorAll('.interp-batch-chip').forEach((el, i) => {
            el.classList.toggle('active', i === idx);
        });
        this.drawEditorCanvas();
    },

    buildPaletteSwatches(bufA, bufB) {
        if (!DOM.interpSwatches) return;
        const counts = new Map();
        const countBuf = (buf) => {
            for (let i = 0; i < buf.length; i += 4) {
                if (buf[i + 3] < 128) continue;
                const hex = `#${((1 << 24) | (buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2]).toString(16).slice(1)}`;
                counts.set(hex, (counts.get(hex) || 0) + 1);
            }
        };
        countBuf(bufA);
        countBuf(bufB);

        this.paletteColors = Array.from(counts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12)
            .map(([hex]) => hex);

        if (this.paletteColors.length > 0) {
            this.activeColor = this.paletteColors[0];
            if (DOM.interpColorInput) DOM.interpColorInput.value = this.activeColor;
        }

        DOM.interpSwatches.innerHTML = '';
        this.paletteColors.forEach(hex => {
            const swatch = document.createElement('button');
            swatch.type = 'button';
            swatch.className = 'interp-swatch';
            swatch.style.backgroundColor = hex;
            swatch.title = hex;
            swatch.addEventListener('click', () => {
                this.activeColor = hex;
                if (DOM.interpColorInput) DOM.interpColorInput.value = hex;
                if (this.activeTool === 'view' || this.activeTool === 'eraser') {
                    this.setEditTool('pencil');
                }
            });
            DOM.interpSwatches.appendChild(swatch);
        });
    },

    drawEditorCanvas() {
        const canvas = DOM.interpEditorCanvas;
        if (!canvas || !this.generatedCanvas || this.canvasW <= 0 || this.canvasH <= 0) return;

        const maxBox = 240;
        const aspect = this.canvasW / this.canvasH;
        canvas.width = aspect >= 1 ? maxBox : Math.max(40, Math.round(maxBox * aspect));
        canvas.height = aspect >= 1 ? Math.max(40, Math.round(maxBox / aspect)) : maxBox;

        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = false;

        if (DOM.interpOnionSkinCheckbox?.checked && this.frameAData && this.frameBData) {
            const drawTint = (imgData, tintCss, alpha) => {
                const tmp = document.createElement('canvas');
                tmp.width = this.canvasW;
                tmp.height = this.canvasH;
                const tctx = tmp.getContext('2d');
                tctx.putImageData(imgData, 0, 0);
                tctx.globalCompositeOperation = 'source-atop';
                tctx.fillStyle = tintCss;
                tctx.fillRect(0, 0, this.canvasW, this.canvasH);

                ctx.save();
                ctx.globalAlpha = alpha;
                ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
                ctx.restore();
            };
            drawTint(this.frameAData, '#f7768e', 0.34);
            drawTint(this.frameBData, '#7aa2f7', 0.34);
        }

        ctx.drawImage(this.generatedCanvas, 0, 0, canvas.width, canvas.height);
    },

    syncEditedSlotCanvas() {
        if (this.scope !== 'batch') return;
        const slot = this.batchSlots[this.selectedBatchIdx];
        if (!slot) return;
        const ctx = slot.canvas.getContext('2d');
        ctx.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
        ctx.drawImage(this.generatedCanvas, 0, 0);
    },

    canvasEventToPixel(e) {
        const canvas = DOM.interpEditorCanvas;
        const rect = canvas.getBoundingClientRect();
        const px = Math.floor(((e.clientX - rect.left) / rect.width) * this.canvasW);
        const py = Math.floor(((e.clientY - rect.top) / rect.height) * this.canvasH);
        return {
            x: Math.max(0, Math.min(this.canvasW - 1, px)),
            y: Math.max(0, Math.min(this.canvasH - 1, py))
        };
    },

    handleCanvasDown(e) {
        if (this.activeTool === 'view') return;
        const pt = this.canvasEventToPixel(e);

        if (this.activeTool === 'eyedropper' || e.altKey) {
            const pix = this.generatedCtx.getImageData(pt.x, pt.y, 1, 1).data;
            if (pix[3] > 0) {
                const hex = `#${((1 << 24) | (pix[0] << 16) | (pix[1] << 8) | pix[2]).toString(16).slice(1)}`;
                this.activeColor = hex;
                if (DOM.interpColorInput) DOM.interpColorInput.value = hex;
                this.setEditTool('pencil');
            }
            return;
        }

        this.undoHistory.push(this.generatedCtx.getImageData(0, 0, this.canvasW, this.canvasH));
        if (this.undoHistory.length > 25) this.undoHistory.shift();
        if (DOM.interpUndoStrokeBtn) DOM.interpUndoStrokeBtn.disabled = this.undoHistory.length <= 1;

        this.isDrawing = true;
        this.lastDrawPixel = pt;
        this.applyPixelDot(pt.x, pt.y);
    },

    handleCanvasMove(e) {
        const pt = this.canvasEventToPixel(e);
        const prev = this.lastDrawPixel || pt;
        const steps = Math.max(Math.abs(pt.x - prev.x), Math.abs(pt.y - prev.y), 1);
        for (let i = 0; i <= steps; i++) {
            const x = Math.round(prev.x + ((pt.x - prev.x) * i) / steps);
            const y = Math.round(prev.y + ((pt.y - prev.y) * i) / steps);
            this.applyPixelDot(x, y);
        }
        this.lastDrawPixel = pt;
    },

    applyPixelDot(x, y) {
        if (this.activeTool === 'eraser') {
            this.generatedCtx.clearRect(x, y, 1, 1);
        } else {
            this.generatedCtx.fillStyle = this.activeColor;
            this.generatedCtx.fillRect(x, y, 1, 1);
        }
        this.syncEditedSlotCanvas();
        this.drawEditorCanvas();
    },

    undoLocalDraw() {
        if (this.undoHistory.length <= 1) return;
        const snap = this.undoHistory.pop();
        this.generatedCtx.putImageData(snap, 0, 0);
        if (DOM.interpUndoStrokeBtn) DOM.interpUndoStrokeBtn.disabled = this.undoHistory.length <= 1;
        this.syncEditedSlotCanvas();
        this.drawEditorCanvas();
    },

    rebuildLiveComparisonCache() {
        const renderStageCanvas = (src, stageW, stageH, dx, dy, w, h) => {
            const c = document.createElement('canvas');
            c.width = stageW;
            c.height = stageH;
            const ctx = c.getContext('2d');
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(src, dx, dy, w, h);
            return c;
        };

        this.previewEpoch = performance.now();

        if (this.scope === 'batch') {
            const candidates = this.getCandidateFrames();
            if (candidates.length < 2) {
                this.previewOrigFrames = [];
                this.previewSmoothFrames = [];
                return;
            }
            const minX = Math.min(...candidates.map(f => -f.offset.x));
            const minY = Math.min(...candidates.map(f => -f.offset.y));
            const maxX = Math.max(...candidates.map(f => -f.offset.x + f.rect.w));
            const maxY = Math.max(...candidates.map(f => -f.offset.y + f.rect.h));
            const sw = Math.max(1, Math.round(maxX - minX));
            const sh = Math.max(1, Math.round(maxY - minY));
            this.previewStageW = sw;
            this.previewStageH = sh;

            const toStageFrame = (srcCanvasOrImg, sx, sy, w, h, offset) => {
                const c = document.createElement('canvas');
                c.width = sw;
                c.height = sh;
                const ctx = c.getContext('2d');
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(srcCanvasOrImg, sx, sy, w, h, Math.round(-offset.x - minX), Math.round(-offset.y - minY), w, h);
                return c;
            };

            const orig = [];
            const smooth = [];
            const slotsByCand = new Map();
            this.batchSlots.forEach(s => {
                if (!slotsByCand.has(s.afterCandidateIdx)) slotsByCand.set(s.afterCandidateIdx, []);
                slotsByCand.get(s.afterCandidateIdx).push(s);
            });

            candidates.forEach((f, ci) => {
                const frameC = toStageFrame(DOM.imageDisplay, f.rect.x, f.rect.y, f.rect.w, f.rect.h, f.offset);
                orig.push({ canvas: frameC, label: `F${f.id}`, isGen: false });
                smooth.push({ canvas: frameC, label: `F${f.id}`, isGen: false });
                (slotsByCand.get(ci) || []).forEach(slot => {
                    const slotC = toStageFrame(slot.canvas, 0, 0, slot.canvas.width, slot.canvas.height, slot.offset);
                    smooth.push({ canvas: slotC, label: `★ F${slot.afterFrameId}→${slot.beforeFrameId}`, isGen: true });
                });
            });

            this.previewOrigFrames = orig;
            this.previewSmoothFrames = smooth;

            if (DOM.interpCompareOrigTag) DOM.interpCompareOrigTag.textContent = `Original (${orig.length} frames)`;
            if (DOM.interpCompareNewTag) DOM.interpCompareNewTag.textContent = `Suavizado (${smooth.length} frames)`;
            return;
        }

        // Alcance de un solo hueco: A -> B vs A -> ★ -> B
        if (!this.frameAData || !this.frameBData || this.canvasW <= 0 || this.canvasH <= 0) return;
        this.previewStageW = this.canvasW;
        this.previewStageH = this.canvasH;
        const cA = document.createElement('canvas');
        cA.width = this.canvasW; cA.height = this.canvasH;
        cA.getContext('2d').putImageData(this.frameAData, 0, 0);

        const cB = document.createElement('canvas');
        cB.width = this.canvasW; cB.height = this.canvasH;
        cB.getContext('2d').putImageData(this.frameBData, 0, 0);

        const mid = renderStageCanvas(this.generatedCanvas, this.canvasW, this.canvasH, 0, 0, this.canvasW, this.canvasH);
        this.previewOrigFrames = [
            { canvas: cA, label: 'A', isGen: false },
            { canvas: cB, label: 'B', isGen: false }
        ];
        this.previewSmoothFrames = [
            { canvas: cA, label: 'A', isGen: false },
            { canvas: mid, label: '★ Intermedio', isGen: true },
            { canvas: cB, label: 'B', isGen: false }
        ];
        if (DOM.interpCompareOrigTag) DOM.interpCompareOrigTag.textContent = 'Original (A → B)';
        if (DOM.interpCompareNewTag) DOM.interpCompareNewTag.textContent = 'Suavizado (A → ★ → B)';
    },

    startLoopPreview() {
        cancelAnimationFrame(this.previewAnimId);
        this.previewEpoch = performance.now();

        const drawFrameOn = (targetCanvas, imgSource) => {
            if (!targetCanvas || !imgSource) return;
            const ctx = targetCanvas.getContext('2d');
            ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
            ctx.imageSmoothingEnabled = false;
            const scale = Math.min(targetCanvas.width / Math.max(1, this.previewStageW), targetCanvas.height / Math.max(1, this.previewStageH));
            const dw = this.previewStageW * scale;
            const dh = this.previewStageH * scale;
            ctx.drawImage(imgSource, (targetCanvas.width - dw) / 2, (targetCanvas.height - dh) / 2, dw, dh);
        };

        let lastKey = '';
        const tick = (now) => {
            if (!this.isOpen) return;
            const origSeq = this.previewOrigFrames;
            const smoothSeq = this.previewSmoothFrames;
            if (origSeq.length > 0 && smoothSeq.length > 0) {
                const fps = Math.max(2, AppState.animation.fps || 12);
                const cycleMs = (origSeq.length / fps) * 1000;
                const phase = ((now - this.previewEpoch) % cycleMs) / cycleMs;
                const oIdx = Math.min(origSeq.length - 1, Math.floor(phase * origSeq.length));
                const sIdx = Math.min(smoothSeq.length - 1, Math.floor(phase * smoothSeq.length));
                const key = `${oIdx}:${sIdx}`;
                if (key !== lastKey) {
                    lastKey = key;
                    drawFrameOn(DOM.interpCompareOrigCanvas, origSeq[oIdx].canvas);
                    drawFrameOn(DOM.interpCompareNewCanvas, smoothSeq[sIdx].canvas);
                    if (DOM.interpComparePhaseLabel) {
                        DOM.interpComparePhaseLabel.textContent = smoothSeq[sIdx].label;
                    }
                }
            }
            this.previewAnimId = requestAnimationFrame(tick);
        };

        this.previewAnimId = requestAnimationFrame(tick);
    },

    trimGeneratedCanvas(canvas, anchorOffset) {
        const w = canvas.width;
        const h = canvas.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const data = ctx.getImageData(0, 0, w, h).data;

        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (data[(y * w + x) * 4 + 3] >= 8) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
        }

        if (maxX < minX || maxY < minY) {
            return { canvas, w, h, offset: { ...anchorOffset } };
        }
        if (minX === 0 && minY === 0 && maxX === w - 1 && maxY === h - 1) {
            return { canvas, w, h, offset: { ...anchorOffset } };
        }

        const tw = maxX - minX + 1;
        const th = maxY - minY + 1;
        const trimmed = document.createElement('canvas');
        trimmed.width = tw;
        trimmed.height = th;
        const tctx = trimmed.getContext('2d');
        tctx.imageSmoothingEnabled = false;
        tctx.drawImage(canvas, minX, minY, tw, th, 0, 0, tw, th);

        return {
            canvas: trimmed,
            w: tw,
            h: th,
            offset: {
                x: Math.round(anchorOffset.x - minX),
                y: Math.round(anchorOffset.y - minY)
            }
        };
    },

    estimatePreferredCols(frames) {
        if (!frames.length) return 1;
        const minY = Math.min(...frames.map(f => f.rect.y));
        const minH = Math.max(8, Math.min(...frames.map(f => f.rect.h)));
        const firstRowCount = frames.filter(f => Math.abs(f.rect.y - minY) <= minH * 0.55).length;
        return Math.max(1, firstRowCount);
    },

    rebuildOrderedSpriteSheet(allFrames, candidates, slots, applyOptions = {}) {
        const img = DOM.imageDisplay;
        const activeClip = AppState.getActiveClip();
        const preferredCols = this.estimatePreferredCols(candidates.length ? candidates : allFrames);

        const preparedSlots = slots.map(slot => {
            const trimmed = this.trimGeneratedCanvas(slot.canvas, slot.offset);
            return {
                ...slot,
                w: trimmed.w,
                h: trimmed.h,
                trimmedCanvas: trimmed.canvas,
                offset: trimmed.offset
            };
        });

        const { orderedItems, slotToNewId, remappedClips } = buildInterleavedSequence(
            allFrames,
            candidates,
            preparedSlots,
            AppState.clips,
            activeClip ? activeClip.id : null
        );

        const sizes = orderedItems.map(entry => entry.kind === 'existing'
            ? { w: entry.frame.rect.w, h: entry.frame.rect.h }
            : { w: entry.slot.w, h: entry.slot.h }
        );
        const layout = computePackedGridLayout(sizes, preferredCols, preparedSlots.length, 4, 2);

        const sheetCanvas = document.createElement('canvas');
        sheetCanvas.width = layout.sheetW;
        sheetCanvas.height = layout.sheetH;
        const sCtx = sheetCanvas.getContext('2d');
        sCtx.imageSmoothingEnabled = false;

        const newFrames = [];
        const newOffsets = {};

        orderedItems.forEach((entry, idx) => {
            const rect = layout.rects[idx];
            const idStr = String(idx);

            if (entry.kind === 'existing') {
                const src = entry.frame;
                sCtx.drawImage(
                    img,
                    src.rect.x, src.rect.y, src.rect.w, src.rect.h,
                    rect.x, rect.y, rect.w, rect.h
                );
                newFrames.push({
                    id: idx,
                    name: src.name,
                    rect,
                    type: 'simple',
                    isGeneratedInterp: Boolean(src.isGeneratedInterp)
                });
                if (src.offset && (src.offset.x !== 0 || src.offset.y !== 0)) {
                    newOffsets[idStr] = { ...src.offset };
                }
            } else {
                const slot = entry.slot;
                sCtx.drawImage(slot.trimmedCanvas, rect.x, rect.y);
                newFrames.push({
                    id: idx,
                    name: slot.name,
                    rect,
                    type: 'simple',
                    isGeneratedInterp: true
                });
                if (slot.offset && (slot.offset.x !== 0 || slot.offset.y !== 0)) {
                    newOffsets[idStr] = { ...slot.offset };
                }
            }
        });

        AppState.frames = newFrames;
        AppState.clips = remappedClips;
        AppState.subFrameOffsets = newOffsets;

        if (applyOptions.fpsScale && applyOptions.fpsScale > 1 && DOM.interpBatchAutoFpsCheckbox?.checked) {
            const nextFps = Math.min(60, Math.max(1, Math.round((AppState.animation.fps || 12) * applyOptions.fpsScale)));
            AppState.animation.fps = nextFps;
            if (DOM.fpsSlider) DOM.fpsSlider.value = String(nextFps);
            if (DOM.fpsValue) DOM.fpsValue.textContent = String(nextFps);
        }

        const firstNewId = preparedSlots.length > 0 ? slotToNewId.get(preparedSlots[0]) : '0';
        AppState.selectedFrameId = firstNewId !== undefined ? parseInt(firstNewId, 10) : 0;
        AppState.selectedSubFrameId = firstNewId !== undefined ? String(firstNewId) : '0';

        if (this.app) {
            this.app.isModifyingImage = true;
            this.app.isPixelEraserStroke = false;
            this.app.isSilentImageCommit = false;
            this.app.modificationMessage = applyOptions.toastMessage || 'Frames intermedios insertados en su lugar.';
        }

        this.closeModal();
        DOM.imageDisplay.src = sheetCanvas.toDataURL('image/png');
    },

    commitToSpriteSheet() {
        if (AppState.isLocked) {
            UIManager.showToast('Desbloquea los frames primero (L)', 'warning');
            return;
        }
        const allFrames = AppState.getFlattenedFrames();
        const candidates = this.getCandidateFrames();
        if (candidates.length < 2) return;

        if (this.scope === 'batch') {
            if (this.batchSlots.length === 0) {
                UIManager.showToast('Espera a que terminen de generarse los frames.', 'warning');
                return;
            }
            const factor = (candidates.length + this.batchSlots.length) / candidates.length;
            this.rebuildOrderedSpriteSheet(allFrames, candidates, this.batchSlots, {
                fpsScale: factor,
                toastMessage: `¡Secuencia completada! ${this.batchSlots.length} frames insertados en orden (${allFrames.length} → ${allFrames.length + this.batchSlots.length}).`
            });
            return;
        }

        if (!this.generatedCanvas || this.canvasW <= 0 || this.canvasH <= 0) return;
        const frameAId = DOM.interpFrameASelect.value;
        const idxA = candidates.findIndex(f => String(f.id) === String(frameAId));
        const frameA = idxA >= 0 ? candidates[idxA] : candidates[0];
        const baseName = `${frameA.name}_mid`;

        const singleCanvas = document.createElement('canvas');
        singleCanvas.width = this.canvasW;
        singleCanvas.height = this.canvasH;
        singleCanvas.getContext('2d').drawImage(this.generatedCanvas, 0, 0);

        const slot = {
            afterCandidateIdx: idxA >= 0 ? idxA : undefined,
            afterFrameId: frameA.id,
            name: baseName,
            canvas: singleCanvas,
            offset: { ...this.offsetAnchor }
        };

        this.rebuildOrderedSpriteSheet(allFrames, candidates, [slot], {
            toastMessage: `Frame "${baseName}" insertado en orden después de F${frameA.id}.`
        });
    }
};
