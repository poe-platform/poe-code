import { meshBounds, type Camera, type Geometry, type Vec3 } from "openscad-engine";
import type { Arguments } from "./arguments.js";

export function imageCamera(geometry: Geometry, args: Arguments): Camera {
  const values = args.camera;
  if (values?.length === 6) {
    const eye = values.slice(0, 3) as Vec3, target = values.slice(3) as Vec3;
    const up: Vec3 = eye[0] === target[0] && eye[1] === target[1] ? [0, eye[2] >= target[2] ? 1 : -1, 0] : [0, 0, 1];
    const distance = Math.hypot(...eye.map((value, axis) => value - target[axis]!));
    return { eye, target, projection: args.projection ?? "orthographic", up, fieldOfView: 22.5, height: distance * 2 * Math.tan(Math.PI / 16) };
  }
  if (values?.length === 7) {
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
    return { eye: target.map((n, i) => n + offset[i]!) as Vec3, target, up: rotate([0, 1, 0]), projection: args.projection ?? "orthographic", fieldOfView: 22.5, height: values[6]! * 2 * Math.tan(Math.PI / 16) };
  }
  const bounds = geometry.dimension === 3 ? meshBounds(geometry) : { min: [Infinity, Infinity, 0], max: [-Infinity, -Infinity, 0] };
  if (geometry.dimension === 2) for (const contour of geometry.contours) for (const point of contour) for (const axis of [0, 1]) {
    bounds.min[axis] = Math.min(bounds.min[axis]!, point[axis]!); bounds.max[axis] = Math.max(bounds.max[axis]!, point[axis]!);
  }
  const target = bounds.min.map((n, i) => Number.isFinite(n) ? (n + bounds.max[i]!) / 2 : 0) as Vec3;
  const radius = Math.hypot(...bounds.max.map((n, i) => n - bounds.min[i]!)) / 2 || 1;
  const distance = Number.isFinite(radius) ? radius * 4 : 4;
  const direction: Vec3 = geometry.dimension === 2 ? [0, 0, 1] : [4 / Math.sqrt(68), -6 / Math.sqrt(68), 4 / Math.sqrt(68)];
  return { eye: target.map((n, i) => n + direction[i]! * distance) as Vec3, target, up: geometry.dimension === 2 ? [0, 1, 0] : [0, 0, 1], projection: args.projection ?? "orthographic" };
}
