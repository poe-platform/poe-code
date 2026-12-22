import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression, parseFilterExpressionSteps } from "./filter-expression.js";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";
import { rawVideoPackets } from "./rawvideo.js";

// FFmpeg's numeric transition options use this order, with custom at -1.
const transitions = [
  "fade", "wipeleft", "wiperight", "wipeup", "wipedown",
  "slideleft", "slideright", "slideup", "slidedown", "circlecrop", "rectcrop", "distance",
  "fadeblack", "fadewhite", "radial", "smoothleft", "smoothright", "smoothup", "smoothdown",
  "circleopen", "circleclose", "vertopen", "vertclose", "horzopen", "horzclose", "dissolve",
  "pixelize", "diagtl", "diagtr", "diagbl", "diagbr", "hlslice", "hrslice", "vuslice", "vdslice",
  "hblur", "fadegrays", "wipetl", "wipetr", "wipebl", "wipebr", "squeezeh", "squeezev",
  "zoomin", "fadefast", "fadeslow", "hlwind", "hrwind", "vuwind", "vdwind",
  "coverleft", "coverright", "coverup", "coverdown", "revealleft", "revealright", "revealup", "revealdown"
];

function smoothstep(low: number, high: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

function random(x: number, y: number): number {
  // The dissolve/wind masks depend on upstream's single-precision arithmetic.
  const f = Math.fround;
  const r = f(f(Math.sin(f(f(x * f(12.9898)) + f(y * f(78.233))))) * f(43758.545));
  return r - Math.floor(r);
}

function mix(a: number, b: number, p: number): number {
  return a * p + b * (1 - p);
}

function mixFloat32(a: number, b: number, p: number): number {
  const f = Math.fround;
  return f(f(a * p) + f(b * f(1 - p)));
}

function smoothstepFloat32(low: number, high: number, value: number): number {
  const f = Math.fround;
  const t = Math.max(0, Math.min(1, f(f(value - low) / f(high - low))));
  return f(f(t * t) * f(3 - f(2 * t)));
}

export function createXfadeTransition(option: string, expression?: string) {
  let value: number;
  try {
    value = parseFilterExpression(option, "xfade", {
      ...Object.fromEntries(transitions.map((name, index) => [name, index])),
      custom: -1, min: -1, max: transitions.length - 1, default: 0
    });
  } catch {
    throw new Error(`Unsupported xfade transition: ${option}`);
  }
  if (!Number.isFinite(value) || value < -1 || value > transitions.length - 1) {
    throw new Error(`Unsupported xfade transition: ${option}`);
  }
  // AVOptions checks the range before lrint rounds exact halves to even.
  const lower = Math.floor(value);
  const index = value - lower === 0.5 ? lower + Math.abs(lower % 2) : Math.round(value);
  const transition = index === -1 ? "custom" : transitions[index]!;
  if (transition === "custom" && !expression) throw new Error("xfade: custom transition requires expr");
  const wind = transition.endsWith("wind");
  const backgroundFade = transition === "fadeblack" || transition === "fadewhite";
  const f = Math.fround;
  const registers = new Float64Array(10);
  const randomStates: BigUint64Array[] = [];
  let customExpression: FilterExpression | undefined;
  return async (a: MediaVideoFrame, b: MediaVideoFrame, p: number, budget: MediaBudgetTracker, signal?: AbortSignal): Promise<Uint8Array> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    if (transition === "custom" && !customExpression) {
      const compile = compileFilterExpressionSteps(expression!, "xfade");
      let step = compile.next();
      while (!step.done) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        step = compile.next();
      }
      customExpression = step.value;
    }
    const { width: w, height: h } = a;
    budget.recordFrame(w, h);
    budget.allocateMemory(a.data.byteLength);
    const output = new Uint8Array(a.data.byteLength);
    const gray = [a, b].every(frame => frame.native?.format === 8 && frame.native.rgba === frame.data);
    const packetA = rawVideoPackets.get(a), packetB = rawVideoPackets.get(b);
    const directPacket = packetA && packetA.format === packetB?.format ? packetA : undefined;
    const halfW = Math.floor(w / 2), halfH = Math.floor(h / 2);
    // Native FADEBLACK/FADEWHITE round every smoothstep and nested mix operation
    // to float32. These two weights are constant for the entire frame.
    const fadeOut = backgroundFade ? smoothstepFloat32(f(1 - f(0.2)), 1, p) : 0;
    const fadeIn = backgroundFade ? smoothstepFloat32(f(0.2), 1, p) : 0;
    const variables = { X: 0, Y: 0, W: w, H: h, A: 0, B: 0, PLANE: 0, P: p };
    const sample = (input: number, plane: number, x: number, y: number) => {
      const xx = Math.max(0, Math.min(w - 1, Math.trunc(x)));
      const yy = Math.max(0, Math.min(h - 1, Math.trunc(y)));
      // RGB filter negotiation uses GBR(A) planes, while MediaVideoFrame is RGBA.
      return (input === 0 ? a : b).data[(yy * w + xx) * 4 + (gray ? 0 : [1, 2, 0, 3][plane]!)]!;
    };
    let work = 0;
    const blurSize = Math.trunc(f(1 + f(halfW * f((p <= 0.5 ? p : f(1 - p)) * 2))));
    for (let y = 0; y < h; y++) {
      // Rolling sums keep hblur linear in the number of pixels.
      const sumA = [0, 0, 0, 0], sumB = [0, 0, 0, 0];
      if (transition === "hblur") {
        for (let x = 0; x < blurSize; x++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          for (let c = 0; c < 4; c++) {
            sumA[c] = f(sumA[c]! + a.data[(y * w + x) * 4 + c]!);
            sumB[c] = f(sumB[c]! + b.data[(y * w + x) * 4 + c]!);
          }
        }
      }
      for (let x = 0; x < w; x++) {
        if (++work % (transition === "custom" ? 16 : 1024) === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const index = (y * w + x) * 4;
        let sourceA = index, sourceB = index, weight = p;
        let background: number | undefined;
        let packetPixel: number | undefined;
        switch (transition) {
          case "wipeleft": weight = x > Math.trunc(w * p) ? 0 : 1; break;
          case "wiperight": weight = x > Math.trunc(w * (1 - p)) ? 1 : 0; break;
          case "wipeup": weight = y > Math.trunc(h * p) ? 0 : 1; break;
          case "wipedown": weight = y > Math.trunc(h * (1 - p)) ? 1 : 0; break;
          case "slideleft": case "slideright": case "slideup": case "slidedown":
          case "coverleft": case "coverright": case "coverup": case "coverdown":
          case "revealleft": case "revealright": case "revealup": case "revealdown": {
            const horizontal = transition.endsWith("left") || transition.endsWith("right");
            const size = horizontal ? w : h;
            const direction = transition.endsWith("left") || transition.endsWith("up") ? -1 : 1;
            const position = (horizontal ? x : y) + Math.trunc(Math.fround(direction * p * size));
            const wrapped = (position % size + size) % size;
            const shifted = (horizontal ? y * w + wrapped : wrapped * w + x) * 4;
            weight = position >= 0 && position < size ? 0 : 1;
            if (!transition.startsWith("cover")) {
              sourceA = shifted;
              // FFmpeg's negative remainder correction returns size at -size,
              // reading the next row/plane rather than wrapping to zero.
              if (directPacket && position === -size) packetPixel = horizontal ? (y + 1) * w : h * w + x;
            }
            if (!transition.startsWith("reveal")) sourceB = shifted;
            break;
          }
          case "circlecrop": case "rectcrop": {
            const distance = Math.hypot(x - halfW, y - halfH);
            const inside = transition === "circlecrop"
              ? distance <= Math.pow(2 * Math.abs(p - 0.5), 3) * Math.hypot(halfW, halfH)
              : Math.abs(x - halfW) < Math.trunc(Math.abs(p - 0.5) * w)
                && Math.abs(y - halfH) < Math.trunc(Math.abs(p - 0.5) * h);
            weight = p < 0.5 ? 0 : 1;
            if (!inside) background = 0;
            break;
          }
          case "distance": {
            let distance = 0;
            for (let c = 0; c < (gray ? 1 : 4); c++) distance += ((a.data[index + c]! - b.data[index + c]!) / 255) ** 2;
            if (Math.sqrt(distance) > p) weight = 0;
            break;
          }
          case "radial": weight = 1 - smoothstep(0, 1, Math.atan2(x - halfW, y - halfH) - (p - 0.5) * Math.PI * 2.5); break;
          case "smoothleft": weight = 1 - smoothstep(0, 1, 1 + x / w - p * 2); break;
          case "smoothright": weight = 1 - smoothstep(0, 1, 1 + (w - 1 - x) / w - p * 2); break;
          case "smoothup": weight = 1 - smoothstep(0, 1, 1 + y / h - p * 2); break;
          case "smoothdown": weight = 1 - smoothstep(0, 1, 1 + (h - 1 - y) / h - p * 2); break;
          case "circleopen": case "circleclose": {
            const closing = transition === "circleclose";
            const smooth = smoothstep(0, 1, Math.hypot(x - halfW, y - halfH) / Math.hypot(halfW, halfH) + ((closing ? 1 - p : p) - 0.5) * 3);
            weight = closing ? 1 - smooth : smooth;
            break;
          }
          case "vertopen": case "vertclose": case "horzopen": case "horzclose": {
            const vertical = transition.startsWith("vert");
            const center = vertical ? halfW : halfH;
            const distance = Math.abs(((vertical ? x : y) - center) / center);
            weight = 1 - smoothstep(0, 1, (transition.endsWith("open") ? 2 - distance : 1 + distance) - p * 2);
            break;
          }
          case "dissolve": weight = random(x, y) * 2 + p * 2 - 1.5 >= 0.5 ? 1 : 0; break;
          case "pixelize": {
            const distance = Math.ceil(Math.min(p, 1 - p) * 50) / 50;
            const size = 2 * distance * Math.min(w, h) / 20;
            if (size > 0) {
              const xx = Math.trunc(Math.min((Math.floor(x / size) + 0.5) * size, w - 1));
              const yy = Math.trunc(Math.min((Math.floor(y / size) + 0.5) * size, h - 1));
              sourceA = sourceB = (yy * w + xx) * 4;
            }
            break;
          }
          case "diagtl": case "diagtr": case "diagbl": case "diagbr": {
            const xx = (transition.endsWith("r") ? w - 1 - x : x) / w;
            const yy = (transition[4] === "b" ? h - 1 - y : y) / h;
            weight = 1 - smoothstep(0, 1, 1 + xx * yy - p * 2);
            break;
          }
          case "hlslice": case "hrslice": case "vuslice": case "vdslice": {
            const position = transition === "hlslice" ? x / w : transition === "hrslice" ? (w - 1 - x) / w
              : transition === "vuslice" ? y / h : (h - 1 - y) / h;
            weight = smoothstep(-0.5, 0, position - p * 1.5) <= (10 * position - Math.floor(10 * position)) ? 1 : 0;
            break;
          }
          case "wipetl": case "wipetr": case "wipebl": case "wipebr": {
            const insideX = transition.endsWith("l") ? x <= Math.trunc(w * p) : x > Math.trunc(w * (1 - p));
            const insideY = transition[4] === "t" ? y <= Math.trunc(h * p) : y > Math.trunc(h * (1 - p));
            weight = insideX && insideY ? 1 : 0;
            break;
          }
          case "squeezeh": case "squeezev": {
            const horizontal = transition === "squeezev";
            const size = horizontal ? w : h;
            const z = 0.5 + ((horizontal ? x : y) / size - 0.5) / p;
            weight = z >= 0 && z <= 1 ? 1 : 0;
            if (weight) {
              const value = Math.fround(Math.fround(z) * (size - 1));
              const lower = Math.floor(value);
              const coordinate = value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
              sourceA = (horizontal ? y * w + coordinate : coordinate * w + x) * 4;
            }
            break;
          }
          case "zoomin": {
            const amount = smoothstep(0.5, 1, p);
            const xx = Math.ceil((0.5 + (x / w - 0.5) * amount) * (w - 1));
            const yy = Math.ceil((0.5 + (y / h - 0.5) * amount) * (h - 1));
            sourceA = (yy * w + xx) * 4;
            weight = smoothstep(0, 0.5, p);
            break;
          }
          case "hlwind": case "hrwind": case "vuwind": case "vdwind": {
            const horizontal = transition[0] === "h";
            let position = f(horizontal ? x / w : y / h);
            if (transition[1] === "l" || transition[1] === "u") position = f(1 - position);
            // Keep upstream's float32 mask, smoothstep and original B/A mix order.
            const mask = f(f(f(position * f(0.8)) + f(f(0.2) * random(horizontal ? 0 : x, horizontal ? y : 0))) - f(f(1 - p) * f(1.2)));
            const t = Math.max(0, Math.min(1, f(mask / f(-0.2))));
            weight = f(f(t * t) * f(3 - f(2 * t)));
            break;
          }
        }
        for (let c = 0; c < 4; c++) {
          let av = a.data[sourceA + c]!;
          const bv = b.data[sourceB + c]!;
          if (packetPixel !== undefined && c < 3) {
            const offset = (directPacket!.format === "gray" ? 0 : [2, 0, 1][c]! * w * h) + packetPixel;
            // A raw packet owns 64 zero padding bytes, never bytes from the next
            // decoded frame. Samples beyond that allocation are not qualified.
            if (offset < directPacket!.pixels.length + 64) av = directPacket!.pixels[offset] ?? 0;
          }
          let value = wind ? f(f(bv * weight) + f(av * f(1 - weight))) : mix(av, bv, weight);
          if (background !== undefined) value = c === 3 ? 255 : background;
          if (backgroundFade) {
            const bg = transition === "fadewhite" ? 255 : 0;
            value = mixFloat32(mixFloat32(av, c === 3 ? av : bg, fadeOut),
              mixFloat32(c === 3 ? bv : bg, bv, fadeIn), p);
          } else if (transition === "fadegrays") {
            const grayA = Math.trunc((a.data[index]! + a.data[index + 1]! + a.data[index + 2]!) / 3);
            const grayB = Math.trunc((b.data[index]! + b.data[index + 1]! + b.data[index + 2]!) / 3);
            const bgA = c === 3 ? av : grayA;
            const bgB = c === 3 ? bv : grayB;
            value = mix(mix(av, bgA, smoothstep(0.8, 1, p)), mix(bgB, bv, smoothstep(0.2, 1, p)), p);
          } else if (transition === "fadefast" || transition === "fadeslow") {
            const difference = Math.abs(av - bv) / 255;
            value = mix(av, bv, Math.pow(p, 1 + Math.log(transition === "fadefast" ? 1 + difference : 2 - difference)));
          } else if (transition === "hblur") {
            const count = Math.min(blurSize, w - x);
            // Upstream rounds both averages and each mix operation to float32.
            value = f(f(f(sumA[c]! / count) * p) + f(f(sumB[c]! / count) * f(1 - p)));
            if (x + blurSize < w) {
              sumA[c] = f(sumA[c]! + (a.data[(y * w + x + blurSize) * 4 + c]! - av));
              sumB[c] = f(sumB[c]! + (b.data[(y * w + x + blurSize) * 4 + c]! - bv));
            } else {
              sumA[c] = f(sumA[c]! - av);
              sumB[c] = f(sumB[c]! - bv);
            }
          } else if (transition === "custom") {
            variables.X = x; variables.Y = y; variables.A = av; variables.B = bv;
            variables.PLANE = gray ? 0 : [2, 0, 1, 3][c]!;
            if (gray && c > 0) value = c === 3 ? 255 : output[index]!;
            else {
              const evaluation = parseFilterExpressionSteps(customExpression!, "xfade", variables, undefined, registers, randomStates, undefined, undefined, sample);
              try {
                let step = evaluation.next();
                while (!step.done) {
                  await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
                  step = evaluation.next();
                }
                value = step.value;
              } finally { evaluation.return(0); }
            }
          }
          // Preserve the existing fade's RGB rounding; native integer planes truncate.
          output[index + c] = transition === "fade" ? Math.round(value) : value;
        }
      }
    }
    return output;
  };
}
