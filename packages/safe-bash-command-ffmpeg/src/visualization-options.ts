import { parseFilterBoolean } from "./filter-boolean.js";
import { parseFilterExpression } from "./filter-expression.js";

// AVOption defaults, ranges and aliases for the RGB visualization renderers.
// The tuple is [default, minimum, maximum, kind, named values].
type Option = readonly [number, number, number, ("int" | "bool" | "double" | "flags")?, Record<string, number>?];
const systems = { ntsc: 0, "470m": 0, ebu: 1, "470bg": 1, smpte: 2, "240m": 3, apple: 4, widergb: 5, cie1931: 6, hdtv: 7, rec709: 7, uhdtv: 8, rec2020: 8, dcip3: 9 };
const envelope = { none: 0, instant: 1, peak: 2, "peak+instant": 3 };
const definitions: Record<string, Record<string, Option>> = {
  pixscope: {
    x: [0.5, 0, 1], y: [0.5, 0, 1], w: [7, 1, 80, "int"], h: [7, 1, 80, "int"],
    o: [0.5, 0, 1], wx: [-1, -1, 1], wy: [-1, -1, 1]
  },
  oscilloscope: {
    x: [0.5, 0, 1], y: [0.5, 0, 1], s: [0.8, 0, 1], t: [0.5, 0, 1], o: [0.8, 0, 1],
    tx: [0.5, 0, 1], ty: [0.9, 0, 1], tw: [0.8, 0.1, 1], th: [0.3, 0.1, 1],
    c: [7, 0, 15, "int"], g: [1, 0, 1, "bool"], st: [1, 0, 1, "bool"], sc: [1, 0, 1, "bool"]
  },
  vectorscope: {
    "mode|m": [0, 0, 5, "int", { gray: 0, tint: 0, color: 1, color2: 2, color3: 3, color4: 4, color5: 5 }],
    x: [1, 0, 2, "int"], y: [2, 0, 2, "int"], "intensity|i": [0.004, 0, 1],
    "envelope|e": [0, 0, 3, "int", envelope],
    "graticule|g": [0, 0, 3, "int", { none: 0, green: 1, color: 2, invert: 3 }],
    "opacity|o": [0.75, 0, 1], "flags|f": [4, 0, 7, "flags", { white: 1, black: 2, name: 4 }],
    "bgopacity|b": [0.3, 0, 1], "lthreshold|l": [0, 0, 1], "hthreshold|h": [1, 0, 1],
    "colorspace|c": [0, 0, 2, "int", { auto: 0, "601": 1, "709": 2 }],
    "tint0|t0": [0, -1, 1], "tint1|t1": [0, -1, 1]
  },
  waveform: {
    "mode|m": [1, 0, 1, "int", { row: 0, column: 1 }], "intensity|i": [0.04, 0, 1],
    "mirror|r": [1, 0, 1, "bool"], "display|d": [1, 0, 2, "int", { overlay: 0, stack: 1, parade: 2 }],
    "components|c": [1, 1, 15, "int"], "envelope|e": [0, 0, 3, "int", envelope],
    "filter|f": [0, 0, 7, "int", { lowpass: 0, flat: 1, aflat: 2, chroma: 3, color: 4, acolor: 5, xflat: 6, yflat: 7 }],
    "graticule|g": [0, 0, 3, "int", { none: 0, green: 1, orange: 2, invert: 3 }],
    "opacity|o": [0.75, 0, 1], "flags|fl": [1, 0, 3, "flags", { numbers: 1, dots: 2 }],
    "scale|s": [0, 0, 2, "int", { digital: 0, millivolts: 1, ire: 2 }], "bgopacity|b": [0.75, 0, 1],
    "tint0|t0": [0, -1, 1], "tint1|t1": [0, -1, 1],
    "fitmode|fm": [0, 0, 1, "int", { none: 0, size: 1 }], "input": [1, 0, 1, "int", { all: 0, first: 1 }]
  },
  ciescope: {
    system: [7, 0, 9, "int", systems], cie: [0, 0, 2, "int", { xyy: 0, ucs: 1, luv: 2 }],
    gamuts: [0, 0, 4095, "flags", Object.fromEntries(Object.entries(systems).map(([key, value]) => [key, 1 << value]))],
    "size|s": [512, 256, 8192, "int"], "intensity|i": [0.001, 0, 1], contrast: [0.75, 0, 1],
    corrgamma: [1, 0, 1, "bool"], showwhite: [0, 0, 1, "bool"], gamma: [2.6, 0.1, 6, "double"], fill: [1, 0, 1, "bool"]
  }
};

export function visualizationOptions(name: string, arguments_: string): Record<string, number> {
  const entries = Object.entries(definitions[name]!);
  const options = Object.fromEntries(entries.map(([key, [value, , , kind]]) => [key.split("|")[0]!, !kind ? Math.fround(value) : value]));
  let position = 0;
  const parts = arguments_ ? arguments_.split(":") : [];
  if (parts.length > 1 && parts.at(-1) === "") parts.pop();
  for (const part of parts) {
    const equal = part.indexOf("=");
    const key = equal < 0 ? entries[position]?.[0].split("|")[0] : part.slice(0, equal).trim();
    if (equal < 0) position++;
    else position = position === 0 ? 1 : 0;
    const text = (equal < 0 ? part : part.slice(equal + 1)).trim();
    const entry = entries.find(([keys]) => keys.split("|").includes(key ?? ""));
    if (!entry) throw new Error(`${name}: options: unknown option ${key ?? part}`);
    const [keys, [defaultValue, min, max, kind, constants = {}]] = entry;
    const canonical = keys.split("|")[0]!;
    let value: number;
    if (kind === "flags") {
      value = text.startsWith("+") || text.startsWith("-") ? options[canonical]! : 0;
      let offset = 0;
      do {
        const remove = text[offset] === "-";
        if (text[offset] === "+" || remove) offset++;
        const start = offset;
        while (offset < text.length && text[offset] !== "+" && text[offset] !== "-") offset++;
        const token = text.slice(start, offset);
        const flag = Object.hasOwn(constants, token) ? constants[token]!
          : parseFilterExpression(token, `${name}: ${canonical}`, constants);
        if (!token || !Number.isInteger(flag) || flag < min || flag > max) throw new Error(`${name}: invalid ${canonical}`);
        value = remove ? value & ~flag : value | flag;
      } while (offset < text.length);
    } else {
      value = kind === "bool" ? Number(parseFilterBoolean(text, `${name}: ${canonical} must be a boolean`))
        : Object.hasOwn(constants, text) ? constants[text]!
        : parseFilterExpression(text, `${name}: ${canonical}`, { ...constants, default: defaultValue, PI: Math.PI, E: Math.E, PHI: (1 + Math.sqrt(5)) / 2 });
    }
    if (!text.trim() || !Number.isFinite(value) || value < min || value > max ||
        ((kind === "int" || kind === "flags") && !Number.isInteger(value))) {
      throw new Error(`${name}: ${canonical} must be ${kind === "int" ? "an integer " : ""}between ${min} and ${max}`);
    }
    if (!kind) value = Math.fround(value);
    options[canonical] = value;
  }
  return options;
}
