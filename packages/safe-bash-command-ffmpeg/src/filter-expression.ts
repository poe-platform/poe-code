import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";

export function parseFilterExpression(...args: Parameters<typeof parseFilterExpressionSteps>): number {
  const work = parseFilterExpressionSteps(...args);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

export function* parseFilterExpressionSteps(expression: string | FilterExpression, filter: string, variables: Record<string, number>, sampleValue?: (channel: number) => number, registers?: Float64Array, randomStates?: BigUint64Array[], print?: (value: number, level: number) => void, spectrumValue?: (component: "real" | "imag", bin: number, channel: number) => number, pixelValue?: (input: number, plane: number, x: number, y: number) => number, budget?: MediaBudgetTracker): Generator<void, number> {
  const root = typeof expression === "string" ? yield* compileFilterExpressionSteps(expression, filter) : expression;
  let work = 0;
  let rootEvaluations = 0;
  function* evaluateNode(node: FilterExpression, evaluate = true): Generator<void, number> {
    // Count across recursive coefficient evaluations, including nested Taylor/root calls.
    if (++work % 1024 === 0) yield;
    const atom = node.atom;
    let value: number;
    if (typeof atom === "number") value = atom;
    else if (typeof atom === "object" && "expression" in atom) {
      value = (yield* evaluateNode(atom.expression, evaluate)) * atom.sign;
    } else {
      const name = typeof atom === "string" ? atom : atom.name;
      if (typeof atom !== "string") {
        // Numeric AVOption constants shadow min/max functions, unlike timeline expressions.
        if (((filter === "aloop" && Object.hasOwn(variables, name)) || filter === "atrim" || filter === "tremolo" || filter === "stereowiden" || filter === "format_version") && (name === "min" || name === "max")) {
          throw new Error(`${filter}: invalid expression`);
        }
        const savedRoot = name === "root" ? registers?.[0] : undefined;
        const args = [yield* evaluateNode(atom.args[0]!, evaluate && name !== "taylor" && name !== "root")];
        for (let i = 1; i < atom.args.length; i++) {
          // Validate both branches, but only evaluate the selected branch.
          const selected = name === "if" ? args[0] !== 0 : args[0] === 0;
          const evaluateArgument = evaluate && (!(name === "if" || name === "ifnot")
            || (args.length === 1 ? selected : !selected));
          args.push(yield* evaluateNode(atom.args[i]!, evaluateArgument));
        }
        if (args.some(arg => !Number.isFinite(arg) && !(filter === "afftfilt" && spectrumValue) && !((filter === "weave" || filter === "doubleweave" || filter === "tmix" || filter === "astats" || filter === "chorus" || filter === "fps: frame rate" || filter === "tremolo" || filter === "crop" || filter === "silenceremove" || filter === "silencedetect" || filter === "afade: silence" || filter === "afade: unity" || filter === "format_version") && Math.abs(arg) === Infinity) && filter !== "asendcmd" && filter !== "asetpts" && filter !== "volume" && filter !== "atrim" && filter !== "aeval" && filter !== "tblend" && filter !== "aselect" && filter !== "ametadata expr" && filter !== "asidedata enable" && filter !== "asetnsamples enable" && filter !== "tmix enable" && filter !== "deband enable" && filter !== "unsharp enable" && filter !== "colorcontrast enable" && filter !== "colorcorrect enable" && filter !== "colorbalance enable" && filter !== "framestep enable" && filter !== "thumbnail enable" && filter !== "metadata enable" && filter !== "negate enable" && filter !== "lutrgb enable" && filter !== "swapuv enable" && filter !== "hue enable" && filter !== "hflip enable" && filter !== "vflip enable" && filter !== "aemphasis" && filter !== "adecorrelate enable" && filter !== "aemphasis enable" && filter !== "asubcut enable" && filter !== "adelay enable" && filter !== "compensationdelay enable" && filter !== "asoftclip enable" && filter !== "dcshift enable" && filter !== "afade enable" && filter !== "stereotools enable" && filter !== "silenceremove enable" && filter !== "afftfilt: enable" && filter !== "afwtdn enable" && filter !== "vibrato enable" && filter !== "tremolo enable" && filter !== "dynaudnorm enable" && filter !== "acrusher enable" && filter !== "highpass enable" && filter !== "lowpass enable" && filter !== "drawbox enable" && filter !== "drawtext enable" && filter !== "gradfun enable" && filter !== "virtualbass enable" && !((filter === "deesser enable" || filter === "sidechaingate enable" || filter === "setpts" || filter === "select" || filter === "overlay" || filter === "crop" || filter === "pad" || filter === "scale" || filter === "drawbox" || filter === "drawgrid" || filter === "drawbox enable") && Number.isNaN(arg)))) {
          throw new Error(`${filter}: invalid expression`);
        }
        if (name === "val" && args.length === 1 && sampleValue) value = evaluate ? sampleValue(args[0]!) : 0;
        else if ((name === "real" || name === "imag") && args.length === 2 && spectrumValue) {
          value = evaluate ? spectrumValue(name, args[0]!, args[1]!) : 0;
        }
        else if (filter === "geq" && pixelValue && (name === "p" || name === "lum") && args.length === 2) {
          value = evaluate ? pixelValue(0, 0, args[0]!, args[1]!) : 0;
        }
        else if (pixelValue && name.length === 2 && (name[0] === "a" || name[0] === "b") && name[1]! >= "0" && name[1]! <= "3" && args.length === 2) {
          value = evaluate ? pixelValue(name[0] === "a" ? 0 : 1, Number(name[1]), args[0]!, args[1]!) : 0;
        }
        else if (registers && ((name === "st" && args.length === 2) || (name === "ld" && args.length === 1))) {
          const index = Math.max(0, Math.min(9, Math.trunc(args[0]!) || 0));
          if (name === "st" && evaluate) {
            registers[index] = args[1]!;
            if (randomStates) {
              const state = randomStates[index];
              if (state) budget?.releaseMemory(state.byteLength);
              delete randomStates[index];
            }
          }
          value = name === "st" ? args[1]! : registers[index]!;
        }
        else if (name === "taylor" && (args.length === 2 || args.length === 3) && registers) {
          value = 0;
          if (evaluate) {
            const index = Math.max(0, Math.min(9, Math.trunc(args[2] ?? 0) || 0));
            const saved = registers[index]!;
            let factor = 1;
            try {
              // FFmpeg reevaluates the coefficient with ld(index) set to each order.
              for (let order = 0; order < 1000; order++) {
                registers[index] = order;
                const coefficient = yield* evaluateNode(atom.args[0]!);
                const previous = value;
                value += factor * coefficient;
                if (previous === value && coefficient !== 0) break;
                factor *= args[1]! / (order + 1);
              }
            } finally {
              registers[index] = saved;
            }
          }
        }
        else if (name === "root" && args.length === 2 && registers) {
          value = 0;
          if (evaluate) {
            let low = -1, high = -1;
            let lowValue = -Number.MAX_VALUE, highValue = Number.MAX_VALUE;
            const maximum = args[1]!;
            const evaluateRoot = function* (): Generator<void, number> {
              // Bound total work even when root searches are nested.
              if (++rootEvaluations > 65536) throw new RangeError(`${filter}: root evaluation limit exceeded`);
              return yield* evaluateNode(atom.args[0]!);
            };
            try {
              for (let i = -1; i < 1024; i++) {
                if (i < 255) {
                  // FFmpeg visits the interval in reversed eight-bit index order.
                  let bits = i & 255;
                  bits = ((bits & 0x55) << 1) | ((bits >>> 1) & 0x55);
                  bits = ((bits & 0x33) << 2) | ((bits >>> 2) & 0x33);
                  bits = ((bits & 0x0f) << 4) | (bits >>> 4);
                  registers[0] = bits * maximum / 255;
                } else {
                  registers[0] = maximum * Math.pow(0.9, i - 255);
                  if (i & 1) registers[0] *= -1;
                  registers[0] += i & 2 ? low : high;
                }
                const result = yield* evaluateRoot();
                if (result <= 0 && result > lowValue) { low = registers[0]!; lowValue = result; }
                if (result >= 0 && result < highValue) { high = registers[0]!; highValue = result; }
                if (low >= 0 && high >= 0) {
                  for (let j = 0; j < 1000; j++) {
                    registers[0] = (low + high) * 0.5;
                    if (low === registers[0] || high === registers[0]) break;
                    const result = yield* evaluateRoot();
                    if (result <= 0) low = registers[0]!;
                    if (result >= 0) high = registers[0]!;
                    if (Number.isNaN(result)) { low = high = result; break; }
                  }
                  break;
                }
              }
              value = -lowValue < highValue ? low : high;
            } finally {
              registers[0] = savedRoot!;
            }
          }
        }
        else if (((name === "random" && args.length === 1) || (name === "randomi" && args.length === 3)) && registers && randomStates) {
          value = 0;
          if (evaluate) {
            const index = Math.max(0, Math.min(9, Math.trunc(args[0]!) || 0));
            let state = randomStates[index];
            if (!state) {
              const seed = BigInt(Math.trunc(registers[index]!) || 0);
              const bytes = 4 * BigUint64Array.BYTES_PER_ELEMENT;
              try {
                budget?.allocateMemory(bytes);
                state = randomStates[index] = new BigUint64Array([seed, seed, seed, 1n]);
              } catch (error) {
                budget?.releaseMemory(bytes);
                throw error;
              }
              // FFmpeg 7 initializes SFC64 with twelve discarded draws.
              for (let i = 0; i < 12; i++) nextRandom(state);
            }
            const random = Number(nextRandom(state));
            registers[index] = random;
            value = name === "randomi" ? args[1]! + (args[2]! - args[1]!) * random / 2 ** 64 : random / 2 ** 64;
          }
        }
        else if (filter === "rotate" && args.length === 1 && (name === "rotw" || name === "roth")) {
          const sin = Math.abs(Math.sin(args[0]!));
          const cos = Math.abs(Math.cos(args[0]!));
          value = name === "rotw" ? variables.iw! * cos + variables.ih! * sin : variables.iw! * sin + variables.ih! * cos;
        }
        else if (name === "print" && (args.length === 1 || args.length === 2) && filter === "atrim") {
          value = args[0]!;
          if (evaluate) print?.(value, Math.trunc(args[1] ?? 32));
        }
        else if ((filter === "lutrgb" || filter === "lutyuv") && name === "gammaval" && args.length === 1) {
          const min = variables.minval!, max = variables.maxval!;
          value = Math.pow((variables.clipval! - min) / (max - min), args[0]!) * (max - min) + min;
        }
        else if (name === "abs" && args.length === 1) value = Math.abs(args[0]!);
        else if (name === "sgn" && args.length === 1) value = Number(args[0]! > 0) - Number(args[0]! < 0);
        else if (name === "sqrt" && args.length === 1) value = Math.sqrt(args[0]!);
        else if (name === "log" && args.length === 1) value = Math.log(args[0]!);
        else if (name === "hypot" && args.length === 2) value = Math.hypot(args[0]!, args[1]!);
        else if (name === "exp" && args.length === 1) value = Math.exp(args[0]!);
        else if (name === "gauss" && args.length === 1) value = Math.exp(-args[0]! * args[0]! / 2) / Math.sqrt(2 * Math.PI);
        else if (name === "sin" && args.length === 1) value = Math.sin(args[0]!);
        else if (name === "cos" && args.length === 1) value = Math.cos(args[0]!);
        else if (name === "tan" && args.length === 1) value = Math.tan(args[0]!);
        else if (name === "asin" && args.length === 1) value = Math.asin(args[0]!);
        else if (name === "acos" && args.length === 1) value = Math.acos(args[0]!);
        else if (name === "atan" && args.length === 1) value = Math.atan(args[0]!);
        else if (name === "atan2" && args.length === 2) value = Math.atan2(args[0]!, args[1]!);
        else if (name === "sinh" && args.length === 1) value = Math.sinh(args[0]!);
        else if (name === "cosh" && args.length === 1) value = Math.cosh(args[0]!);
        else if (name === "tanh" && args.length === 1) value = Math.tanh(args[0]!);
        else if (name === "squish" && args.length === 1) value = 1 / (1 + Math.exp(4 * args[0]!));
        else if (name === "isnan" && args.length === 1) value = Number(Number.isNaN(args[0]));
        else if (name === "isinf" && args.length === 1) value = Number(args[0] === Infinity || args[0] === -Infinity);
        else if (name === "not" && args.length === 1) value = Number(args[0] === 0);
        else if (name === "floor" && args.length === 1) value = Math.floor(args[0]!);
        else if (name === "ceil" && args.length === 1) value = Math.ceil(args[0]!);
        else if (name === "trunc" && args.length === 1) value = Math.trunc(args[0]!);
        // FFmpeg rounds halfway values away from zero, including negative values.
        else if (name === "round" && args.length === 1) value = args[0]! < 0 ? -Math.round(-args[0]!) : Math.round(args[0]!);
        else if (name === "eq" && args.length === 2) value = Number(args[0] === args[1]);
        else if (name === "gte" && args.length === 2) value = Number(args[0]! >= args[1]!);
        else if (name === "lte" && args.length === 2) value = Number(args[0]! <= args[1]!);
        else if (name === "lt" && args.length === 2) value = Number(args[0]! < args[1]!);
        else if (name === "if" && (args.length === 2 || args.length === 3)) value = args[0] !== 0 ? args[1]! : (args[2] ?? 0);
        else if (name === "ifnot" && (args.length === 2 || args.length === 3)) value = args[0] === 0 ? args[1]! : (args[2] ?? 0);
        else if (name === "gt" && args.length === 2) value = Number(args[0]! > args[1]!);
        else if (name === "pow" && args.length === 2) value = Math.pow(args[0]!, args[1]!);
        else if ((name === "bitand" || name === "bitor") && args.length === 2) {
          value = NaN;
          if (args.every(Number.isFinite)) {
            // Number bitwise operators truncate to 32 bits; FFmpeg uses int64 operands.
            const left = BigInt(Math.trunc(args[0]!));
            const right = BigInt(Math.trunc(args[1]!));
            value = Number(name === "bitand" ? left & right : left | right);
          }
        }
        else if (name === "mod" && args.length === 2) value = args[0]! - Math.floor(args[0]! / args[1]!) * args[1]!;
        else if (name === "gcd" && args.length === 2) {
          value = Math.abs(Math.trunc(args[0]!));
          let divisor = Math.abs(Math.trunc(args[1]!));
          if (!Number.isFinite(value) || !Number.isFinite(divisor)) value = NaN;
          else while (divisor !== 0) {
            const remainder = value % divisor;
            value = divisor;
            divisor = remainder;
          }
        }
        // FFmpeg's ordered comparisons select the second operand for NaN.
        else if (name === "min" && args.length === 2) value = args[0]! < args[1]! ? args[0]! : args[1]!;
        else if (name === "max" && args.length === 2) value = args[0]! > args[1]! ? args[0]! : args[1]!;
        else if (name === "clip" && args.length === 3) value = args[1]! > args[2]! ? NaN : Math.max(args[1]!, Math.min(args[2]!, args[0]!));
        else if (name === "lerp" && args.length === 3) value = args[0]! + (args[1]! - args[0]!) * args[2]!;
        else if (name === "between" && args.length === 3) value = Number(args[0]! >= args[1]! && args[0]! <= args[2]!);
        else throw new Error(`${filter}: invalid or unsupported expression`);
      } else if ((filter === "asidedata enable" || filter === "afftfilt: enable" || filter === "afwtdn enable" || filter === "crop" || filter === "drawbox enable" || filter === "colorcontrast enable" || filter === "afade enable" || filter === "acrusher enable") && name.toLowerCase() === "nan") {
        value = NaN;
      } else if ((filter === "asidedata enable" || filter === "weave" || filter === "doubleweave" || filter === "tmix" || filter === "deesser" || filter === "deesser" || filter === "deesser" || filter === "afftfilt: enable" || filter === "afwtdn enable" || filter === "astats" || filter === "tremolo" || filter === "silenceremove" || filter === "drawbox enable" || filter === "afade enable" || filter === "acrusher enable") && (name.toLowerCase() === "inf" || name.toLowerCase() === "infinity")) {
        value = Infinity;
      } else if (Object.hasOwn(variables, name)) {
        value = variables[name]!;
      } else if (name === "PI") {
        value = Math.PI;
      } else if (name === "E") {
        value = Math.E;
      } else if (name === "PHI") {
        value = (1 + Math.sqrt(5)) / 2;
      } else {
        throw new Error(`${filter}: invalid or unsupported expression`);
      }
    }
    for (const power of node.powers) value = Math.pow(value, yield* evaluateNode(power, evaluate));
    value *= node.sign;
    for (const { operator, right: operand } of node.operations) {
      const right = yield* evaluateNode(operand, evaluate);
      if (operator === ";") value = right;
      else if (operator === "+") value += right;
      else if (operator === "-") value -= right;
      else if (operator === "*") value *= right;
      else value /= right;
    }
    // Discard skipped results before their parent validates function arguments.
    return evaluate ? value : 0;
  }
  // Validate all functions before emitting any print() side effects.
  if (print) yield* evaluateNode(root, false);
  const angle = yield* evaluateNode(root);
  if ((!Number.isFinite(angle) && !(filter === "afftfilt" && spectrumValue) && !((filter === "pad: aspect" || filter === "weave" || filter === "doubleweave" || filter === "tmix" || filter === "astats" || filter === "chorus" || filter === "fps: frame rate" || filter === "tremolo" || filter === "crop" || filter === "silenceremove" || filter === "silencedetect" || filter === "afade: silence" || filter === "afade: unity" || filter === "format_version" || filter === "virtualbass" || filter === "deesser") && Math.abs(angle) === Infinity) && filter !== "asendcmd" && filter !== "asetpts" && filter !== "volume" && filter !== "atrim" && filter !== "aeval" && filter !== "tblend" && filter !== "aselect" && filter !== "ametadata expr" && filter !== "asidedata enable" && filter !== "asetnsamples enable" && filter !== "tmix enable" && filter !== "deband enable" && filter !== "unsharp enable" && filter !== "colorcontrast enable" && filter !== "colorcorrect enable" && filter !== "colorbalance enable" && filter !== "framestep enable" && filter !== "thumbnail enable" && filter !== "metadata enable" && filter !== "negate enable" && filter !== "lutrgb enable" && filter !== "swapuv enable" && filter !== "hue enable" && filter !== "hflip enable" && filter !== "vflip enable" && filter !== "adecorrelate enable" && filter !== "aemphasis enable" && filter !== "asubcut enable" && filter !== "adelay enable" && filter !== "compensationdelay enable" && filter !== "asoftclip enable" && filter !== "dcshift enable" && filter !== "afade enable" && filter !== "stereotools enable" && filter !== "silenceremove enable" && filter !== "afftfilt: enable" && filter !== "afwtdn enable" && filter !== "vibrato enable" && filter !== "tremolo enable" && filter !== "dynaudnorm enable" && filter !== "acrusher enable" && filter !== "highpass enable" && filter !== "lowpass enable" && filter !== "drawbox enable" && filter !== "drawtext enable" && filter !== "gradfun enable" && filter !== "virtualbass enable" && !((filter === "deesser enable" || filter === "sidechaingate enable" || filter === "select" || filter === "overlay" || filter === "crop" || filter === "pad" || filter === "scale" || filter === "drawbox" || filter === "drawgrid" || filter === "drawbox enable") && Number.isNaN(angle)))) throw new Error(`${filter}: invalid or unsupported expression`);
  return angle;
}

function nextRandom(state: BigUint64Array): bigint {
  const a = state[0]!, b = state[1]!, c = state[2]!, counter = state[3]!;
  const next = BigInt.asUintN(64, a + b + counter);
  state[0] = b ^ (b >> 11n);
  state[1] = c * 9n;
  state[2] = ((c << 24n) | (c >> 40n)) + next;
  state[3] = counter + 1n;
  return next;
}
