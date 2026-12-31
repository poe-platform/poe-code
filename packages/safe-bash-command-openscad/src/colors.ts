import type { Color } from "openscad-engine";

// Named OpenSCAD palette colors. Lighting remains the independent renderer's.
const schemes: Record<string, { background: string; preview: string; solid: string; planar: string; bottom?: string }> = {
  Cornfield: { background: "ffffe5", preview: "f9d72c", solid: "ffec5e", planar: "00bf99" },
  Metallic: { background: "aaaaff", preview: "ddddff", solid: "ddddff", planar: "00bf99" },
  Sunset: { background: "aa4444", preview: "ffaaaa", solid: "ffaaaa", planar: "00bf99" },
  Starnight: { background: "000000", preview: "ffffe0", solid: "ffffe0", planar: "9370db" },
  BeforeDawn: { background: "333333", preview: "cccccc", solid: "cccccc", planar: "00bf99" },
  Nature: { background: "fafafa", preview: "16a085", solid: "16a085", planar: "00bf99" },
  "Daylight Gem": { background: "f0f0f0", preview: "02daf7", solid: "02daf7", planar: "0498cf" },
  "Nocturnal Gem": { background: "0c0c0c", preview: "02daf7", solid: "02daf7", planar: "0498cf" },
  DeepOcean: { background: "333333", preview: "eeeeee", solid: "eeeeee", planar: "9370db" },
  Solarized: { background: "fdf6e3", preview: "b58800", solid: "b58800", planar: "6c71c4" },
  Tomorrow: { background: "f8f8f8", preview: "4271ae", solid: "3e999f", planar: "718c00" },
  "Tomorrow Night": { background: "1d1f21", preview: "81a2be", solid: "8abeb7", planar: "b5bd68" },
  ClearSky: { background: "87ceeb", bottom: "c9e9f6", preview: "f9d72c", solid: "ffec5e", planar: "00bf99" },
  "Nord Dark": { background: "2e3440", preview: "88c0d0", solid: "7fa3c7", planar: "81a1c1" },
  "Nord Light": { background: "e5e9f0", preview: "88c0d0", solid: "81a1c1", planar: "81a1c1" },
  Monotone: { background: "ffffe5", preview: "f9d72c", solid: "f9d72c", planar: "00bf99" }
};

export function imageColors(name: string | undefined, dimension: 2 | 3, preview: boolean): { background?: Color; backgroundBottom?: Color; color?: Color } {
  if (name === undefined) return {};
  if (!Object.hasOwn(schemes, name)) throw new Error(`unknown color scheme '${name}'; available: ${Object.keys(schemes).join(", ")}`);
  const scheme = schemes[name]!;
  const rgba = (hex: string): Color => [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255, 1];
  return { background: rgba(scheme.background), backgroundBottom: rgba(scheme.bottom ?? scheme.background), color: rgba(preview ? scheme.preview : dimension === 2 ? scheme.planar : scheme.solid) };
}
