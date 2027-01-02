import { readFileWithSignal, resolvePath } from "./files.js";
import { legacyImportFormats, type SceneNode } from "./scene.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { isPng, readHeightImage, type HeightImage } from "./png-read.js";
import { readZip } from "./zip.js";
import type { Diagnostic } from "./ast.js";
import { formatValue } from "./values.js";

export interface AssetOptions {
  readFile?: (filename: string) => Promise<Uint8Array>;
  fonts?: ReadonlyMap<string, Uint8Array>;
  maxAssetBytes?: number;
  maxAssetFiles?: number;
  signal?: AbortSignal;
}
export interface GeometryAsset { filename: string; bytes: Uint8Array; format?: string; image?: HeightImage; archive?: Map<string, Uint8Array> }

export async function loadAssets(scene: readonly SceneNode[], options: AssetOptions, budget: GeometryBudget, onDiagnostic?: (diagnostic: Diagnostic) => void): Promise<Map<SceneNode, GeometryAsset>> {
  const assets = new Map<SceneNode, GeometryAsset>(), cache = new Map<string, GeometryAsset>();
  const maximum = options.maxAssetBytes ?? 64 * 1024 * 1024, maxFiles = options.maxAssetFiles ?? 1024;
  if (![maximum, maxFiles].every(n => Number.isSafeInteger(n) && n >= 0)) throw new RangeError("asset limits must be nonnegative safe integers");
  let total = 0;
  for (const bytes of options.fonts?.values() ?? []) total += bytes.length;
  const fontCount = options.fonts?.size ?? 0;
  if (total > maximum) throw new RangeError("asset byte limit exceeded");
  if (fontCount > maxFiles) throw new RangeError("asset file limit exceeded");
  const pending = [...scene], seen = new Set<SceneNode>();
  while (pending.length) {
    options.signal?.throwIfAborted();
    if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    if (node.modifiers.includes("*") || node.modifiers.includes("%")) continue;
    for (const child of node.children) pending.push(child);
    const forcedFormat = legacyImportFormats.get(node.operation);
    if (node.operation !== "import" && node.operation !== "surface" && forcedFormat === undefined) continue;
    const value = node.parameters.file, filename = value === undefined ? "" : typeof value === "string" ? value : formatValue(value);
    const from = node.location.file, slash = from.lastIndexOf("/"), directory = slash < 0 ? "." : from.slice(0, slash) || "/";
    if (node.operation === "import" && !["stl", "off", "obj", "svg", "dxf", "3mf", "amf"].includes(filename.slice(filename.lastIndexOf(".") + 1).toLowerCase())) {
      onDiagnostic?.({ severity: "error", message: `Unsupported file format while trying to import file '${filename ? resolvePath(directory, filename) : ""}'`, location: node.location });
      continue;
    }
    if (!filename) {
      onDiagnostic?.({ severity: "warning", message: "The file '' couldn't be opened.", location: node.location });
      continue;
    }
    if (!options.readFile) throw new TypeError(`${node.operation} requires an explicit readFile callback`);
    const path = resolvePath(directory, filename);
    let found = cache.get(path);
    if (!found) {
      if (cache.size + fontCount >= maxFiles) throw new RangeError("asset file limit exceeded");
      try {
        const bytes = await readFileWithSignal(options.readFile, path, options.signal);
        total += bytes.length;
        if (total > maximum) throw new RangeError("asset byte limit exceeded");
        found = { filename: path, bytes }; cache.set(path, found);
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
      }
    }
    if (!found) {
      const extension = forcedFormat === undefined ? filename.toLowerCase() : "." + forcedFormat;
      const surface = node.operation === "surface";
      const message = surface ? `The file '${path}' couldn't be opened.`
        : extension.endsWith(".dxf") ? `Can't open DXF file '${path}'.`
        : extension.endsWith(".svg") ? `Can't open file '${path}'`
        : `Can't open import file '${path}'`;
      onDiagnostic?.({ severity: !surface && extension.endsWith(".svg") ? "error" : "warning", message, location: node.location });
      continue;
    }
    const extension = found.filename.slice(found.filename.lastIndexOf(".") + 1).toLowerCase();
    const compressedAmf = extension === "amf" && found.bytes[0] === 80 && found.bytes[1] === 75;
    if (node.operation === "import" && !found.archive && (extension === "3mf" || compressedAmf)) {
      found.archive = await readZip(found.bytes, maximum - total, budget);
      for (const bytes of found.archive.values()) total += bytes.length;
    }
    if (node.operation === "surface" && !found.image && isPng(found.bytes)) found.image = await readHeightImage(found.bytes, budget);
    assets.set(node, forcedFormat === undefined ? found : { ...found, format: forcedFormat });
  }
  return assets;
}
