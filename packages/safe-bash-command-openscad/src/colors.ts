import type { Color } from "openscad-engine";

// Named OpenSCAD palette colors. Lighting remains the independent renderer's.
const schemes: Record<string, { axes: string; background: string; preview: string; solid: string; planar: string; bottom?: string; cut: string; contour: string; previewCut?: string }> = {
  Cornfield: { axes: "000000", contour: "ff0000", background: "ffffe5", preview: "f9d72c", solid: "f9d72c", planar: "00bf99", cut: "9dcb51" },
  Metallic: { axes: "222233", contour: "ff0000", background: "aaaaff", preview: "ddddff", solid: "ddddff", planar: "00bf99", cut: "dd22dd" },
  Sunset: { axes: "220d0d", contour: "ff0000", background: "aa4444", preview: "ffaaaa", solid: "ffaaaa", planar: "00bf99", cut: "882233" },
  Starnight: { axes: "e5e5e5", contour: "ff00ff", background: "000000", preview: "ffffe0", solid: "ffffe0", planar: "9370db", cut: "00ffff" },
  BeforeDawn: { axes: "c1c1c1", contour: "ff0000", background: "333333", preview: "cccccc", solid: "cccccc", planar: "00bf99", cut: "5563dd" },
  Nature: { axes: "323232", contour: "ff0000", background: "fafafa", preview: "16a085", solid: "16a085", planar: "00bf99", cut: "dbf4da" },
  "Daylight Gem": { axes: "373947", contour: "b6f1eb", background: "f0f0f0", preview: "02daf7", solid: "02daf7", planar: "0498cf", cut: "014da1" },
  "Nocturnal Gem": { axes: "a7a9b7", contour: "b6f1eb", background: "0c0c0c", preview: "02daf7", solid: "02daf7", planar: "0498cf", cut: "014da1" },
  DeepOcean: { axes: "c1c1c1", contour: "ff00ff", background: "333333", preview: "eeeeee", solid: "eeeeee", planar: "9370db", cut: "0babc8" },
  Solarized: { axes: "191816", contour: "b58800", background: "fdf6e3", preview: "b58800", solid: "b58800", planar: "6c71c4", cut: "882233" },
  Tomorrow: { axes: "181818", contour: "c82829", background: "f8f8f8", preview: "4271ae", solid: "3e999f", planar: "718c00", cut: "eab700", previewCut: "f5871f" },
  "Tomorrow Night": { axes: "e8e8e8", contour: "cc6666", background: "1d1f21", preview: "81a2be", solid: "8abeb7", planar: "b5bd68", cut: "f0c674", previewCut: "de935f" },
  ClearSky: { axes: "000000", contour: "ff0000", background: "87ceeb", bottom: "c9e9f6", preview: "f9d72c", solid: "ffec5e", planar: "00bf99", cut: "9dcb51" },
  "Nord Dark": { axes: "4c566a", contour: "8fbcbb", background: "2e3440", preview: "88c0d0", solid: "7fa3c7", planar: "81a1c1", cut: "5e81ac" },
  "Nord Light": { axes: "b8bfcc", contour: "8fbcbb", background: "e5e9f0", preview: "88c0d0", solid: "81a1c1", planar: "81a1c1", cut: "5e81ac" },
  Monotone: { axes: "191916", contour: "ff0000", background: "ffffe5", preview: "f9d72c", solid: "f9d72c", planar: "00bf99", cut: "f9d72c" }
};

export function imageColors(name: string | undefined, dimension: 2 | 3, preview: boolean): { background?: Color; backgroundBottom?: Color; color?: Color; cutColor?: Color; contourColor?: Color; axesColor?: Color } {
  name ??= "Cornfield";
  if (!Object.hasOwn(schemes, name)) throw new Error(`unknown color scheme '${name}'; available: ${Object.keys(schemes).join(", ")}`);
  const scheme = schemes[name]!;
  const rgba = (hex: string): Color => [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255, 1];
  return { axesColor: rgba(scheme.axes), ...(dimension === 2 && !preview ? { contourColor: rgba(scheme.contour) } : {}), cutColor: rgba(preview ? scheme.previewCut ?? scheme.cut : scheme.cut), background: rgba(scheme.background), backgroundBottom: rgba(scheme.bottom ?? scheme.background), color: rgba(preview ? scheme.preview : dimension === 2 ? scheme.planar : scheme.solid) };
}
