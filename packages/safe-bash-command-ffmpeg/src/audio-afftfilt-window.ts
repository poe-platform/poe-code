import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { besselI0 } from "./audio-resample-bessel.js";

// FFmpeg 7 window_func.h (LGPL-2.1-or-later), Copyright (c) 2015 Paul B Mahol.
// The array order is FFmpeg's public win_func ID; overlap=1 selects this overlap.
export const fftWindows = [
  { name: "rect", overlap: 0 }, { name: "hann", overlap: 0.5 },
  { name: "hamming", overlap: 0.5 }, { name: "blackman", overlap: 0.661 },
  { name: "bartlett", overlap: 0.5 }, { name: "welch", overlap: 0.293 },
  { name: "flattop", overlap: 0.841 }, { name: "bharris", overlap: 0.661 },
  { name: "bnuttall", overlap: 0.661 }, { name: "sine", overlap: 0.75 },
  { name: "nuttall", overlap: 0.663 }, { name: "bhann", overlap: 0.5 },
  { name: "lanczos", overlap: 0.75 }, { name: "gauss", overlap: 0.75 },
  { name: "tukey", overlap: 0.33 }, { name: "dolph", overlap: 0.5 },
  { name: "cauchy", overlap: 0.75 }, { name: "parzen", overlap: 0.75 },
  { name: "poisson", overlap: 0.75 }, { name: "bohman", overlap: 0.75 },
  { name: "kaiser", overlap: 0.75 }
];

// The caller reserves this window together with the FFT buffers before allocation.
export async function createFftWindow(size: number, name: string, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const window = new Float32Array(size);
  if (name === "dolph") {
    const beta = Math.cosh(7.6009022095419887 / (size - 1));
    const c = 1 - 1 / (beta * beta);
    let norm = 0, operations = 0;
    for (let n = Math.floor((size - 1) / 2); n >= 0; n--) {
      let sum = n === 0 ? 1 : 0, b = 1, previous = 1;
      for (let j = 1; j <= n && sum !== previous; b *= (n - j) * (1 / j), j++) {
        if (operations++ % 1024 === 0) { await yieldTurn(signal); budget.checkCpu(); }
        previous = sum;
        b *= c * (size - n - j) * (1 / j);
        sum += b;
      }
      sum /= size - 1 - n;
      if (norm === 0) norm = sum;
      window[n] = window[size - 1 - n] = sum / norm;
    }
  }
  const kaiserScale = name === "kaiser" ? 1 / besselI0(12) : 0;
  for (let n = 0; n < size; n++) {
    if (n % 1024 === 0) { await yieldTurn(signal); budget.checkCpu(); }
    const angle = 2 * Math.PI * n / (size - 1);
    const x = 2 * (n / (size - 1) - 0.5);
    let weight: number;
    switch (name) {
      case "rect": weight = 1; break;
      case "hann": weight = 0.5 * (1 - Math.cos(angle)); break;
      case "hamming": weight = 0.54 - 0.46 * Math.cos(angle); break;
      case "blackman": weight = 0.42659 - 0.49656 * Math.cos(angle) + 0.076849 * Math.cos(2 * angle); break;
      case "bartlett": weight = 1 - Math.abs((n - (size - 1) / 2) / ((size - 1) / 2)); break;
      case "welch": weight = 1 - (n - (size - 1) / 2) / ((size - 1) / 2) * (n - (size - 1) / 2) / ((size - 1) / 2); break;
      case "flattop":
        weight = 1 - 1.985844164102 * Math.cos(angle) + 1.791176438506 * Math.cos(2 * angle)
          - 1.282075284005 * Math.cos(3 * angle) + 0.667777530266 * Math.cos(4 * angle)
          - 0.240160796576 * Math.cos(5 * angle) + 0.056656381764 * Math.cos(6 * angle)
          - 0.008134974479 * Math.cos(7 * angle) + 0.000624544650 * Math.cos(8 * angle)
          - 0.000019808998 * Math.cos(9 * angle) + 0.000000132974 * Math.cos(10 * angle);
        break;
      case "bharris": weight = 0.35875 - 0.48829 * Math.cos(angle) + 0.14128 * Math.cos(2 * angle) - 0.01168 * Math.cos(3 * angle); break;
      case "bnuttall": weight = 0.3635819 - 0.4891775 * Math.cos(angle) + 0.1365995 * Math.cos(2 * angle) - 0.0106411 * Math.cos(3 * angle); break;
      case "sine": weight = Math.sin(Math.PI * n / (size - 1)); break;
      case "nuttall": weight = 0.355768 - 0.487396 * Math.cos(angle) + 0.144232 * Math.cos(2 * angle) - 0.012604 * Math.cos(3 * angle); break;
      case "bhann": weight = 0.62 - 0.48 * Math.abs(n / (size - 1) - 0.5) - 0.38 * Math.cos(angle); break;
      case "lanczos": {
        const position = 2 * n / (size - 1) - 1;
        weight = position === 0 ? 1 : Math.sin(Math.PI * position) / (Math.PI * position);
        break;
      }
      case "gauss": {
        // Native integer division truncates the center for even window lengths.
        const position = (n - Math.trunc((size - 1) / 2)) / (0.4 * (size - 1) / 2);
        weight = Math.exp(-0.5 * (position * position));
        break;
      }
      case "tukey": {
        const middle = (size - 1) / 2, distance = Math.abs(n - middle);
        weight = distance >= 0.3 * middle
          ? 0.5 * (1 + Math.cos(Math.PI * (distance - 0.3 * middle) / ((1 - 0.3) * middle))) : 1;
        break;
      }
      case "dolph": weight = window[n]!; break;
      case "cauchy": weight = x <= -0.5 || x >= 0.5 ? 0 : Math.min(1, Math.abs(1 / (1 + 4 * 16 * x * x))); break;
      case "parzen":
        if (x > 0.25 && x <= 0.5) weight = -2 * Math.fround(Math.fround(-1 + 2 * x) ** 3);
        else if (x >= -0.5 && x < -0.25) weight = 2 * Math.fround(Math.fround(1 + 2 * x) ** 3);
        else if (x >= -0.25 && x < 0) weight = 1 - 24 * x * x - 48 * x * x * x;
        else if (x >= 0 && x <= 0.25) weight = 1 - 24 * x * x + 48 * x * x * x;
        else weight = 0;
        break;
      case "poisson": weight = x >= -0.5 && x <= 0.5 ? Math.exp(-6 * Math.abs(x)) : 0; break;
      case "bohman": weight = (1 - Math.abs(x)) * Math.cos(Math.PI * Math.abs(x)) + 1 / Math.PI * Math.sin(Math.PI * Math.abs(x)); break;
      case "kaiser": {
        const position = n * (2 / (size - 1)) - 1;
        weight = besselI0(12 * Math.sqrt(1 - position * position)) * kaiserScale;
        break;
      }
      default: throw new Error("afftfilt: unsupported option win_func");
    }
    window[n] = Math.sqrt(Math.fround(Math.fround(weight) / size));
  }
  return window;
}
