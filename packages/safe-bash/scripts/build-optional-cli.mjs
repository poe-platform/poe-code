import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { buildPackage } from "./build.mjs";
import { buildOptionalPackage } from "./build-optional.mjs";

try {
  if (process.argv.length !== 2) throw new Error("Optional workspace build accepts no arguments");
  const rootDir = fileURLToPath(new URL("../../..", import.meta.url));
  const result = await buildOptionalPackage({
    rootDir,
    compile: buildPackage,
  });
  if (result.status === 0) {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (manifest.devDependencies?.["safe-bash-contracts"]?.startsWith("npm:")) await import("./build-browser-entries.mjs");
    else {
      const { buildBrowserShellOutputs } = await import("../../../scripts/bundle-safe-bash.mjs");
      await buildBrowserShellOutputs(rootDir);
    }
  }
  process.exitCode = result.status;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
