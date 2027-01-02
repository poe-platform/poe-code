import { meshBounds, type Camera, type Geometry, type PreviewGeometry, type Vec3 } from "openscad-engine";
import type { Arguments } from "./arguments.js";

export function imageCamera(geometry: Geometry | PreviewGeometry, args: Arguments, initial?: Camera): Camera {
  const automatic = !args.camera && !initial;
  const values = args.camera ?? (automatic ? [0, 0, 0, 55, 0, 25, 140] : undefined);
  let camera: Camera;
  if (values?.length === 6) {
    const eye = values.slice(0, 3) as Vec3, target = values.slice(3) as Vec3;
    const up: Vec3 = eye[0] === target[0] && eye[1] === target[1] ? [0, eye[2] >= target[2] ? 1 : -1, 0] : [0, 0, 1];
    const distance = Math.hypot(...eye.map((value, axis) => value - target[axis]!));
    camera = { eye, target, projection: args.projection ?? "perspective", up, fieldOfView: 22.5, height: distance * 2 * Math.tan(Math.PI / 16) };
  } else if (values?.length === 7) {
    const target = values.slice(0, 3) as Vec3;
    const rotate = (point: Vec3): Vec3 => {
      let [x, y, z] = point;
      for (const axis of [0, 1, 2]) {
        const angle = values[axis + 3]! * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
        if (axis === 0) [y, z] = [y * c - z * s, y * s + z * c];
        else if (axis === 1) [x, z] = [x * c + z * s, -x * s + z * c];
        else [x, y] = [x * c - y * s, x * s + y * c];
      }
      return [x, y, z];
    };
    const offset = rotate([0, 0, values[6]!]);
    camera = { eye: target.map((n, i) => n + offset[i]!) as Vec3, target, up: rotate([0, 1, 0]), projection: args.projection ?? "perspective", fieldOfView: 22.5, height: values[6]! * 2 * Math.tan(Math.PI / 16) };
  } else camera = initial!;
  if (automatic || args.viewAll) {
    const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const layer of ["vertices" in geometry || "contours" in geometry ? geometry.preview?.mesh ?? geometry : geometry.preview.mesh, ...geometry.preview?.backgrounds ?? [], ...geometry.preview?.highlights ?? []]) {
      const next = layer.dimension === 3 ? meshBounds(layer) : { min: [Infinity, Infinity, 0], max: [-Infinity, -Infinity, 0] };
      if (layer.dimension === 2) for (const contour of layer.contours) for (const point of contour) for (const axis of [0, 1]) {
        next.min[axis] = Math.min(next.min[axis]!, point[axis]!); next.max[axis] = Math.max(next.max[axis]!, point[axis]!);
      }
      if (!next.min.every(Number.isFinite) || !next.max.every(Number.isFinite)) continue;
      for (const axis of [0, 1, 2]) {
        bounds.min[axis] = Math.min(bounds.min[axis]!, next.min[axis]!); bounds.max[axis] = Math.max(bounds.max[axis]!, next.max[axis]!);
      }
    }
    if (!bounds.min.every(Number.isFinite)) return args.projection ? { ...camera, projection: args.projection } : camera;
    const center = bounds.min.map((n, i) => Number.isFinite(n) ? n + (bounds.max[i]! - n) / 2 : 0) as Vec3;
    const target = automatic || args.autoCenter ? center : camera.target;
    const extent = Math.hypot(...bounds.max.map((n, i) => n - bounds.min[i]!)) / 2;
    // Native fitting encloses the bounds in a sphere, including any offset
    // from the retained target. The distance does not depend on image aspect.
    const radius = (Number.isFinite(extent) && extent > 0 ? extent : 1) + Math.hypot(...center.map((n, i) => n - target[i]!));
    const halfAngle = (camera.fieldOfView ?? 45) * Math.PI / 360, distance = radius / Math.sin(halfAngle);
    const offset = camera.eye.map((n, i) => n - camera.target[i]!), length = Math.hypot(...offset);
    camera = { ...camera, target, eye: target.map((n, i) => n + offset[i]! * distance / length) as Vec3, height: distance * 2 * Math.tan(halfAngle) };
  }
  return args.projection ? { ...camera, projection: args.projection } : camera;
}
