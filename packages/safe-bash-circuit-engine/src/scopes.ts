import type { XmlElement } from "@poe-code/xml-ast";
import type { CircuitScope, ScopePlot } from "./types.js";

function checkedScope(scope: CircuitScope): CircuitScope {
  if (![scope.element, scope.flags].every(n => Number.isSafeInteger(n) && n >= 0)
    || !Number.isSafeInteger(scope.position) || scope.position < (scope.embeddedElement === undefined ? 0 : -1)
    || scope.embeddedElement !== undefined && (!Number.isSafeInteger(scope.embeddedElement) || scope.embeddedElement < 0)
    || !Number.isSafeInteger(scope.speed) || scope.speed < 1) throw new Error("invalid scope settings");
  for (const plot of scope.plots) {
    if (![plot.element, plot.value, plot.flags].every(n => Number.isSafeInteger(n) && n >= 0)
      || !Number.isFinite(plot.scale) || plot.scale <= 0
      || plot.manualScale !== undefined && (!Number.isFinite(plot.manualScale) || plot.manualScale <= 0)
      || plot.position !== undefined && !Number.isFinite(plot.position)) throw new Error("invalid scope plot");
  }
  if (scope.xy?.some(n => !Number.isSafeInteger(n) || n < -1)) throw new Error("invalid scope XY channel");
  return Object.freeze({ ...scope, plots: Object.freeze(scope.plots.map(p => Object.freeze(p))),
    ...(scope.xy ? { xy: Object.freeze([...scope.xy]) } : {}) });
}

export function readXmlScope(node: XmlElement, embeddedElement?: number): CircuitScope {
  const attrs = new Map(node.attributes.map(a => [a.name, a.value]));
  const element = Number(attrs.get("en") ?? 0), flags = attrs.get("f") ?? "x3";
  const flagValue = Number(flags.startsWith("x") ? `0${flags}` : flags);
  if (!Number.isSafeInteger(flagValue) || flagValue < 0 || flagValue > 0x7fffffff) throw new Error("invalid scope flags");
  if (node.namespace || node.text.trim()) throw new Error("unsupported scope content");
  const plots = node.children.map(p => {
    if (p.name !== "p" || p.namespace || p.children.length || p.text.trim()) throw new Error("unsupported scope plot content");
    const a = new Map(p.attributes.map(a => [a.name, a.value]));
    return { element: Number(a.get("e") ?? element), value: Number(a.get("v") ?? 0), scale: Number(a.get("sc") ?? 5), flags: Number(a.get("f") ?? 0),
      ...(a.has("ms") ? { manualScale: Number(a.get("ms")), position: Number(a.get("mp") ?? 0) } : {}) };
  });
  const xyKeys = ["xy2x", "xy2y", "xy2br", "xy2r", "xy2g", "xy2b"];
  return checkedScope({ element, speed: Number(attrs.get("sp") ?? 64), flags: (flagValue & ~4096) | (flagValue & 16 ? 0x200000 : 0),
    ...(embeddedElement === undefined ? {} : { embeddedElement }),
    position: Number(attrs.get("p") ?? 0), label: attrs.get("x") ?? "", plots,
    ...(xyKeys.some(k => attrs.has(k)) ? { xy: xyKeys.map((k, i) => Number(attrs.get(k) ?? (i < 2 ? i : -1))) } : {}) });
}

export function readLegacyScope(words: readonly string[], index: number, elementTypes: readonly string[] = [], circuitFlags = 1, embeddedElement?: number): CircuitScope {
  const element = Number(words[1]), speed = Number(words[2]), rawValue = Number(words[3]), rawFlags = Number(words[4]);
  if (!Number.isSafeInteger(rawFlags) || rawFlags < 0 || rawFlags > 0x7fffffff) throw new Error("invalid scope flags");
  const voltageScale = Number(words[5]), currentScale = Number(words[6]);
  let cursor = 7, position = index;
  if (words[cursor] !== undefined) position = Number(words[cursor++]);
  const modern = Boolean(rawFlags & 4096), value = rawValue === 1 ? 7 : rawValue;
  let plots: ScopePlot[] = [{ element, value, scale: modern && (value === 3 || value === 2) ? currentScale : voltageScale, flags: 0 }];
  if (modern) {
    const count = Number(words[cursor++]);
    if (!Number.isSafeInteger(count) || count < 1 || count > words.length) throw new Error("invalid scope plot count");
    for (let i = 1; i < count; i++) {
      const element = Number(words[cursor++]), value = Number(words[cursor++]);
      plots.push({ element, value: value === 1 ? 7 : value, scale: value === 3 || value === 2 || rawFlags & 128 ? currentScale : voltageScale, flags: 0 });
    }
    for (let i = 0; i < plots.length; i++) if ([2, 7].includes(plots[i]!.value) && words[cursor] !== undefined && Number.isFinite(Number(words[cursor])))
      plots[i] = { ...plots[i]!, scale: Number(words[cursor++]) };
  } else {
    const other = rawFlags & 32 ? Number(words[cursor++]) : -1;
    if (rawFlags & 128 && other >= 0) plots.push({ element: other, value: 0, scale: currentScale, flags: 0 });
    else if (value === 0 && circuitFlags & 1 && !["O", "p", "M", "211", "aout"].includes(elementTypes[element] ?? "")) plots.push({ element, value: 3, scale: currentScale, flags: 0 });
  }
  if (rawFlags & 2048) plots[0] = { ...plots[0]!, flags: Number(words[cursor++]) };

  // Adding a second trace of the same quantity replaces the shared scale.
  const scales = new Map(plots.map(p => [p.value, p.scale]));
  plots = plots.map(p => ({ ...p, scale: scales.get(p.value)! }));
  if (rawFlags & 16) plots = plots.map(p => ({ ...p, manualScale: p.scale / (p.value === 7 ? 8 : 4), position: p.value === 7 ? -100 : 0 }));
  return checkedScope({ ...(embeddedElement === undefined ? {} : { embeddedElement }), element, speed, flags: (rawFlags & ~(32 | 2048 | 4096)) | (rawFlags & 16 ? 0x200000 : 0), position,
    label: words.slice(cursor).join(" ").replaceAll("\\s", " "), plots });
}
