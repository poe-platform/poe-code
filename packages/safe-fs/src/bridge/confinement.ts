import { FsError } from "../contracts/errors.js";

function denied(path: string): never {
  throw new FsError("EACCES", { syscall: "resolve", path, message: "path escapes the bridge cwd" });
}

function relativeComponents(root: string, path: string): string[] {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("\0")) denied(path);
  const boundary = root.split("/").filter(Boolean);
  const components = path.split("/").filter(Boolean);
  let index = 0;
  for (const component of boundary) {
    while (components[index] === ".") index++;
    if (components[index] !== component) denied(path);
    index++;
  }
  const relative = components.slice(index);
  let depth = 0;
  for (const component of relative) {
    if (component === ".") continue;
    if (component === "..") {
      if (depth === 0) denied(path);
      depth--;
    } else depth++;
  }
  if (path.endsWith("/")) relative.push(".");
  return relative;
}

export function assertBridgePath(root: string, path: string): void {
  if (root !== "/") relativeComponents(root, path);
}

export function relativeBridgePath(root: string, path: string): string {
  return "/" + relativeComponents(root, path).join("/");
}
