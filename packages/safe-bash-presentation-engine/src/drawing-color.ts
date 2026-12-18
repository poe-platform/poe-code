import { presetColors } from "./preset-colors.js";

type RGB = [number, number, number];
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const linear = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const srgb = (value: number) => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

function number(raw: string | undefined, percentage = true): number | undefined {
  if (!raw) return undefined;
  const percent = percentage && raw.endsWith("%");
  const text = percent ? raw.slice(0, -1) : raw;
  const digits = text.startsWith("+") || text.startsWith("-") ? text.slice(1) : text;
  if (!digits || [...digits].some(c => !"0123456789".includes(c) && !(percent && c === "."))) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || (!percent && !Number.isSafeInteger(value))) return undefined;
  return percentage ? value / (percent ? 100 : 100000) : value;
}
function fromHex(value: string | undefined): RGB | undefined {
  if (value?.length !== 6 || [...value.toUpperCase()].some(c => !"0123456789ABCDEF".includes(c))) return undefined;
  return [Number.parseInt(value.slice(0, 2), 16) / 255, Number.parseInt(value.slice(2, 4), 16) / 255, Number.parseInt(value.slice(4, 6), 16) / 255];
}
function fromHsl(hue: number, saturation: number, luminance: number): RGB {
  const chroma = (1 - Math.abs(2 * luminance - 1)) * saturation;
  const sector = ((hue % 360) + 360) % 360 / 60;
  const x = chroma * (1 - Math.abs(sector % 2 - 1));
  const base: RGB = sector < 1 ? [chroma, x, 0] : sector < 2 ? [x, chroma, 0] : sector < 3 ? [0, chroma, x] : sector < 4 ? [0, x, chroma] : sector < 5 ? [x, 0, chroma] : [chroma, 0, x];
  return base.map(c => c + luminance - chroma / 2) as RGB;
}
function toHsl([r, g, b]: RGB): RGB {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  const luminance = (max + min) / 2;
  const hue = delta === 0 ? 0 : max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [hue * 60, delta === 0 ? 0 : delta / (1 - Math.abs(2 * luminance - 1)), luminance];
}

/** Resolve only persisted values; system colors never consult the host palette. */
export function readDrawingColor(kind: string, attributes: Readonly<Record<string, string | undefined>>): RGB | undefined {
  if (kind === "srgbClr") return fromHex(attributes.val);
  if (kind === "sysClr") return fromHex(attributes.lastClr);
  if (kind === "prstClr") return fromHex(presetColors.get(attributes.val ?? ""));
  if (kind === "scrgbClr") {
    const channels = [attributes.r, attributes.g, attributes.b].map(value => number(value));
    if (channels.some(value => value === undefined)) return undefined;
    return channels.map(value => srgb(clamp(value!))) as RGB;
  }
  if (kind === "hslClr") {
    const hue = number(attributes.hue, false), saturation = number(attributes.sat), luminance = number(attributes.lum);
    if (hue === undefined || hue < 0 || hue >= 21600000 || saturation === undefined || saturation < 0 || saturation > 1 || luminance === undefined || luminance < 0 || luminance > 1) return undefined;
    return fromHsl(hue / 60000, saturation, luminance);
  }
  return undefined;
}

/** Apply one transform at a time so retained XML never collects transform lists.
 * RGB output cannot represent translucent paint without a background. */
export function transformDrawingColor(rgb: RGB, kind: string, raw: string | undefined): boolean {
  const amount = number(raw, kind !== "hue" && kind !== "hueOff");
  let next: RGB;
  if (kind === "comp") {
    const [h, s, l] = toHsl(rgb); next = fromHsl(h + 180, s, l);
  } else if (kind === "inv") next = rgb.map(c => srgb(1 - linear(c))) as RGB;
  else if (kind === "gray") {
    const gray = rgb[0] * 0.22 + rgb[1] * 0.72 + rgb[2] * 0.06; next = [gray, gray, gray];
  } else if (kind === "gamma" || kind === "invGamma") next = rgb.map(kind === "gamma" ? srgb : linear) as RGB;
  else {
    if (amount === undefined) return false;
    if (kind === "alpha" || kind === "alphaMod") return amount === 1;
    if (kind === "alphaOff") return amount === 0;
    if (kind === "tint" || kind === "shade") {
      if (amount < 0 || amount > 1) return false;
      next = rgb.map(c => srgb(kind === "tint" ? 1 - (1 - linear(c)) * amount : linear(c) * amount)) as RGB;
    } else {
      const component = kind.endsWith("Mod") || kind.endsWith("Off") ? kind.slice(0, -3) : kind;
      const mode = kind.slice(component.length);
      if (!["", "Mod", "Off"].includes(mode) || (mode !== "Off" && amount < 0)) return false;
      if (["hue", "sat", "lum"].includes(component)) {
        const hsl = toHsl(rgb), index = component === "hue" ? 0 : component === "sat" ? 1 : 2;
        const value = component === "hue" && mode !== "Mod" ? amount / 60000 : amount;
        hsl[index] = mode === "Mod" ? hsl[index] * value : mode === "Off" ? hsl[index] + value : value;
        if (index !== 0) hsl[index] = clamp(hsl[index]);
        next = fromHsl(...hsl);
      } else if (["red", "green", "blue"].includes(component)) {
        const index = component === "red" ? 0 : component === "green" ? 1 : 2;
        next = [...rgb];
        const value = linear(next[index]);
        next[index] = srgb(clamp(mode === "Mod" ? value * amount : mode === "Off" ? value + amount : amount));
      } else return false;
    }
  }
  for (const index of [0, 1, 2] as const) rgb[index] = clamp(next[index]);
  return true;
}

export function drawingColorHex(rgb: RGB): string {
  return rgb.map(value => Math.round(clamp(value) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}
