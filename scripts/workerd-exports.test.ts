import { readFileSync } from "node:fs";
import { valid } from "semver";
import { expect, it } from "vitest";
import { canonicalFsExports } from "../packages/package-lint/src/bundle-policy.js";

function manifest(file: string) {
  return JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
}
function resolve(value: any, conditions: string[]): any {
  if (value === null || typeof value === "string") return value;
  for (const [key, target] of Object.entries(value ?? {})) {
    if (key === "default" || conditions.includes(key)) return resolve(target, conditions);
  }
}
const root = manifest("../package.json");
it.each(["./safe-fs", "./safe-fs/core"])("resolves %s to the portable publisher under workerd", route => {
  const entry = root.exports[route];
  expect(resolve(entry, ["workerd", "worker", "import"])).toBe(entry.browser);
  expect(resolve(entry, ["types", "workerd", "import"])).toBe(entry.types.browser);
  expect(entry).toEqual(canonicalFsExports[route]);
});
it.each(["./safe-js", "./safe-js/core", "./safejs", "./safejs/core", "./safe-js/workerd"])("resolves %s to the workerd runtime and declarations", route => {
  expect(resolve(root.exports[route], ["workerd", "worker", "import"])).toBe("./dist/published/safe-js/workerd.js");
  expect(resolve(root.exports[route], ["types", "workerd", "import"])).toBe("./dist/types/safe-js/workerd.d.ts");
});
it("delegates filesystem platform selection to its required public peer", () => {
  const version = root.peerDependencies["@poe-platform/safe-fs"];
  expect(valid(version)).toBe(version);
  expect(version).toBe(root.peerDependencies["@poe-platform/safe-bash"]);
  expect(root.peerDependenciesMeta?.["@poe-platform/safe-fs"]?.optional).not.toBe(true);
  expect(Object.keys(root.imports).some(key => key.startsWith("#safe-fs-"))).toBe(false);
});
it("includes the workerd bundle in the root published files", () => {
  expect(root.files).toContain("dist");
});
