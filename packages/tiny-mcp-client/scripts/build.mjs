import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";
import { assertSafeOutputDirectory } from "../../../scripts/guard-package-dist.mjs";

const require = createRequire(import.meta.url);
const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const distDir = path.join(packageDir, "dist");
await mkdir(path.join(packageDir, "out"), { recursive: true });
const temporaryDir = await mkdtemp(path.join(packageDir, "out", "declarations-"));

try {
  await assertSafeOutputDirectory(packageDir, distDir);
  await rm(distDir, { recursive: true, force: true });
  execFileSync(
    process.execPath,
    [path.join(path.dirname(require.resolve("@typescript/native/package.json")), "bin/tsc"), "--emitDeclarationOnly"],
    { cwd: packageDir, stdio: "inherit" }
  );

  for (const entry of ["index", "index.browser"]) {
    const declarationBundle = await rollup({
      input: path.join(distDir, entry + ".d.ts"),
      external: (source) => source.startsWith("node:"),
      plugins: [dts({ respectExternal: true,
        tsconfig: path.join(packageDir, "tsconfig.json"), compilerOptions: { customConditions: entry === "index.browser" ? ["browser"] : [] } })]
    });
    await declarationBundle.write({ file: path.join(temporaryDir, entry + ".d.ts"), format: "es" });
    await declarationBundle.close();
  }

  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
  await build({
    entryPoints: [path.join(packageDir, "src", "index.ts")],
    outfile: path.join(distDir, "index.js"),
    bundle: true,
    external: ["@poe-code/safe-fs", "@poe-code/safe-fs/*"],
    format: "esm",
    platform: "node",
    target: "node18"
  });
  await build({
    entryPoints: [path.join(packageDir, "src", "index.browser.ts")],
    outfile: path.join(distDir, "index.browser.js"),
    bundle: true, format: "esm", platform: "neutral", target: "es2022",
    mainFields: ["module", "main"], conditions: ["workerd", "browser"], external: ["@poe-code/safe-fs", "@poe-code/safe-fs/*"]
  });
  const oauthRequire = createRequire(import.meta.resolve("mcp-oauth"));
  await cp(path.join(path.dirname(oauthRequire.resolve("jose/package.json")), "LICENSE.md"), path.join(distDir, "LICENSE.jose"));
  await cp(path.join(path.dirname(oauthRequire.resolve("@noble/hashes")), "LICENSE"), path.join(distDir, "LICENSE.noble-hashes"));
  for (const entry of ["index", "index.browser"])
    await cp(path.join(temporaryDir, entry + ".d.ts"), path.join(distDir, entry + ".d.ts"));
} finally {
  await rm(temporaryDir, { recursive: true, force: true });
}
