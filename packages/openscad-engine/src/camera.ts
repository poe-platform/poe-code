import { cross, dot, normalize, subtract, type Vec3 } from "./mesh.js";

export interface Camera {
  eye: Vec3;
  target: Vec3;
  up?: Vec3;
  projection?: "orthographic" | "perspective";
  fieldOfView?: number;
  /** Visible height in model units for an orthographic camera. */
  height?: number;
}

export function cameraFrame(camera: Camera): { forward: Vec3; right: Vec3; up: Vec3; distance: number; fieldOfView: number } {
  if (![camera.eye, camera.target, camera.up ?? [0, 0, 1]].every(vector => vector.length === 3 && vector.every(Number.isFinite))) throw new TypeError("camera coordinates must be finite");
  const offset = subtract(camera.target, camera.eye), distance = Math.hypot(...offset);
  const forward = normalize(offset), right = normalize(cross(forward, camera.up ?? [0, 0, 1])), up = cross(right, forward);
  if (!Number.isFinite(distance) || dot(right, right) === 0 || dot(forward, forward) === 0) throw new TypeError("camera direction and up vector must be distinct and nonzero");
  const fieldOfView = camera.fieldOfView ?? 45;
  if (camera.height !== undefined && (!Number.isFinite(camera.height) || camera.height <= 0) || !Number.isFinite(fieldOfView) || fieldOfView <= 0 || fieldOfView >= 180) throw new RangeError("invalid camera height or field of view");
  return { forward, right, up, distance, fieldOfView };
}
