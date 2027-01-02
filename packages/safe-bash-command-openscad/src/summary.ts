import { summarizeGeometry, type Camera, type Geometry, type GeometryOptions, type GeometrySummary } from "openscad-engine";

interface Summary {
  geometry?: GeometrySummary;
  camera?: { translation: number[]; rotation: number[]; distance: number; fov: number };
  time?: { hours: number; minutes: number; seconds: number; milliseconds: number; total: number; time: string };
  cache?: { input_files: { entries: number; bytes: number; max_size: number } };
}

export async function createSummary(geometry: Geometry | undefined, fields: readonly string[], options: GeometryOptions & {
  camera?: Camera;
  rotation?: number[];
  started: number;
  cache: { entries: number; bytes: number; max_size: number };
}): Promise<Summary | null> {
  const selected = new Set(fields), summary: Summary = {};
  if (selected.has("all") || selected.has("geometry")) {
    const value = await summarizeGeometry(geometry, options);
    if (value) {
      if (!selected.has("all") && !selected.has("bounding-box")) delete value.bounding_box;
      summary.geometry = value;
    }
  }
  if (selected.has("all") || selected.has("cache")) summary.cache = { input_files: options.cache };
  if ((selected.has("all") || selected.has("camera")) && options.camera) {
    const camera = options.camera, offset = camera.eye.map((value, axis) => value - camera.target[axis]!), distance = Math.hypot(...offset);
    let rotation = options.rotation;
    if (!rotation) {
      const z = offset.map(value => distance ? value / distance : 0), up = camera.up ?? [0, 0, 1];
      const right = [up[1]! * z[2]! - up[2]! * z[1]!, up[2]! * z[0]! - up[0]! * z[2]!, up[0]! * z[1]! - up[1]! * z[0]!];
      const length = Math.hypot(...right), x = right.map(value => length ? value / length : 0);
      const yZ = z[0]! * x[1]! - z[1]! * x[0]!;
      const degrees = (angle: number): number => (angle * 180 / Math.PI + 360) % 360;
      rotation = [degrees(Math.atan2(yZ, z[2]!)), degrees(Math.asin(Math.max(-1, Math.min(1, -x[2]!)))), degrees(Math.atan2(x[1]!, x[0]!))];
    }
    summary.camera = { translation: camera.target, rotation, distance, fov: camera.fieldOfView ?? 45 };
  }
  if (selected.has("all") || selected.has("time")) {
    const total = Math.max(0, Math.floor(performance.now() - options.started)), hours = Math.floor(total / 3_600_000),
      minutes = Math.floor(total / 60_000) % 60, seconds = Math.floor(total / 1000) % 60, milliseconds = total % 1000;
    summary.time = { hours, minutes, seconds, milliseconds, total,
      time: `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(milliseconds).padStart(3, "0")}` };
  }
  return Object.keys(summary).length ? summary : null;
}

export function summaryText(summary: Summary | null): string {
  if (!summary) return "";
  const lines: string[] = [];
  if (summary.cache) lines.push(`Input files in cache: ${summary.cache.input_files.entries}`, `Input cache size in bytes: ${summary.cache.input_files.bytes}`);
  if (summary.time) lines.push(`Total rendering time: ${summary.time.time}`);
  if (summary.geometry) {
    const geometry = summary.geometry;
    lines.push(`Top level object is a ${geometry.dimensions}D object:`, `   Convex: ${geometry.convex ? "yes" : "no"}`);
    if (geometry.dimensions === 3) lines.push(`   Vertices: ${geometry.vertices}`, `   Facets: ${geometry.facets}`);
    else lines.push(`   Contours: ${geometry.contours}`);
    if (geometry.bounding_box) lines.push(`   Bounding box: [${geometry.bounding_box.min.join(", ")}] - [${geometry.bounding_box.max.join(", ")}]`);
  }
  if (summary.camera) lines.push("Camera:", `   Translation: ${summary.camera.translation.join(", ")}`, `   Rotation: ${summary.camera.rotation.join(", ")}`, `   Distance: ${summary.camera.distance}`, `   FOV: ${summary.camera.fov}`);
  return lines.join("\n") + "\n";
}
