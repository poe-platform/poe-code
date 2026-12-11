import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const entryPoints = {};
for (const target of Object.values(manifest.exports)) {
  const browser = target.browser ?? target.workerd;
  if (typeof browser !== "string" || browser === target.import) continue;
  const output = browser.slice("./dist/".length, -3);
  let source = output + ".ts";
  if (source === "yq-browser/index.ts") source = "yq.browser.ts";
  else if (source === "commands/network/index.browser.ts") source = "commands/network/public.ts";
  else if (source === "commands/node/index.browser.ts") source = "commands/node/browser.ts";
  else if (!existsSync(path.join(root, "src", source))) source = output.replace(".browser", "") + ".ts";
  assert.ok(existsSync(path.join(root, "src", source)), "Missing browser source: " + source);
  entryPoints[output] = path.join(root, "src", source);
}
await build({
  absWorkingDir: root,
  tsconfig: path.join(root, "tsconfig.build.json"),
  entryPoints,
  outdir: path.join(root, "dist"),
  platform: "browser",
  conditions: ["workerd", "browser"],
  format: "esm",
  target: "es2023",
  sourcemap: true
});
