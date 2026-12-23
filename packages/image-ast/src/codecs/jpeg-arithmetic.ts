/* Adapted from IJG jcarith.c / jaricom.c, developed 1997-2009 by Guido Vollbeding.
 * libjpeg-turbo modifications Copyright (C) 2015, 2018, 2021-2022, D. R. Commander.
 * TypeScript adaptation: block streaming and spectral selection, 2026.
 * See ../../LICENSE.jpeg for distribution terms.
 */

import { qmStates as states } from "./qm-states.js";

/** Adaptive JPEG entropy coding, with default DAC conditioning L=0, U=1, K=5. */
export function createJpegArithmeticEncoder(bytes: number[]) {
  let a = 0x10000, c = 0, ct = 11, buffer = -1, pendingFF = 0, pendingZero = 0;
  const dcStats = [new Uint8Array(64), new Uint8Array(64)];
  const acStats = [new Uint8Array(256), new Uint8Array(256)];
  const context = new Uint8Array(4);
  const fixed = new Uint8Array([113]);
  const emit = (byte: number) => { bytes.push(byte); if (byte === 255) bytes.push(0); };
  const zeros = () => { while (pendingZero > 0) { bytes.push(0); pendingZero--; } };
  const flush = (carry: boolean) => {
    if (carry) {
      if (buffer >= 0) { zeros(); emit(buffer + 1); }
      pendingZero += pendingFF;
      pendingFF = 0;
    } else {
      if (buffer === 0) pendingZero++;
      else if (buffer >= 0) { zeros(); emit(buffer); }
      if (pendingFF > 0) {
        zeros();
        while (pendingFF > 0) { emit(255); pendingFF--; }
      }
    }
  };
  const bit = (stats: Uint8Array, index: number, value: number) => {
    const state = stats[index]!, packed = states[state & 127]!, qe = packed >>> 16;
    a -= qe;
    if (value !== state >>> 7) {
      if (a >= qe) { c += a; a = qe; }
      stats[index] = (state & 128) ^ (packed & 255);
    } else {
      if (a >= 0x8000) return;
      if (a < qe) { c += a; a = qe; }
      stats[index] = (state & 128) ^ ((packed >>> 8) & 255);
    }
    do {
      a *= 2; c *= 2;
      if (--ct === 0) {
        const byte = c >>> 19;
        if (byte === 255) pendingFF++;
        else { flush(byte > 255); buffer = byte & 255; }
        c &= 0x7ffff;
        ct = 8;
      }
    } while (a < 0x8000);
  };
  return {
    reset() {
      a = 0x10000; c = 0; ct = 11; buffer = -1; pendingFF = 0; pendingZero = 0;
      for (const stats of [...dcStats, ...acStats]) stats.fill(0);
      context.fill(0);
    },
    finish() {
      const end = ((a - 1 + c) & 0xffff0000) >>> 0;
      c = (end < c ? end + 0x8000 : end) * 2 ** ct;
      flush((c & 0xf8000000) !== 0);
      if ((c & 0x7fff800) !== 0) {
        zeros(); emit((c >>> 19) & 255);
        if ((c & 0x7f800) !== 0) emit((c >>> 11) & 255);
      }
    },
    block(zz: Int32Array, previousDc: number, component: number, dc: boolean, ac: boolean) {
      const table = component === 0 ? 0 : 1;
      if (dc) {
        const stats = dcStats[table]!;
        let index = context[component]!, value = zz[0]! - previousDc;
        bit(stats, index, value === 0 ? 0 : 1);
        if (value === 0) context[component] = 0;
        else {
          const negative = value < 0;
          bit(stats, index + 1, negative ? 1 : 0);
          index += negative ? 3 : 2;
          context[component] = negative ? 8 : 4;
          value = Math.abs(value) - 1;
          let magnitude = 0;
          if (value !== 0) {
            bit(stats, index, 1);
            magnitude = 1;
            index = 20;
            for (let remaining = value >>> 1; remaining; remaining >>>= 1) {
              bit(stats, index++, 1); magnitude *= 2;
            }
          }
          bit(stats, index, 0);
          if (magnitude > 1) context[component] += 8;
          index += 14;
          while ((magnitude >>>= 1) !== 0) bit(stats, index, (magnitude & value) ? 1 : 0);
        }
      }
      if (ac) {
        const stats = acStats[table]!;
        let end = 63;
        while (end > 0 && zz[end] === 0) end--;
        let k = 1;
        for (; k <= end; k++) {
          let index = 3 * (k - 1);
          bit(stats, index, 0);
          while (zz[k] === 0) { bit(stats, index + 1, 0); index += 3; k++; }
          bit(stats, index + 1, 1);
          bit(fixed, 0, zz[k]! < 0 ? 1 : 0);
          const value = Math.abs(zz[k]!) - 1;
          index += 2;
          let magnitude = 0;
          if (value !== 0) {
            bit(stats, index, 1); magnitude = 1;
            let remaining = value >>> 1;
            if (remaining !== 0) {
              bit(stats, index, 1); magnitude = 2;
              index = k <= 5 ? 189 : 217;
              while ((remaining >>>= 1) !== 0) { bit(stats, index++, 1); magnitude *= 2; }
            }
          }
          bit(stats, index, 0);
          index += 14;
          while ((magnitude >>>= 1) !== 0) bit(stats, index, (magnitude & value) ? 1 : 0);
        }
        if (k <= 63) bit(stats, 3 * (k - 1), 1);
      }
    }
  };
}
