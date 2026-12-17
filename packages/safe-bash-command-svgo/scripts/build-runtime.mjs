import { build } from "esbuild";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const entry = import.meta.resolve("svgo/browser");
const result = await build({
  entryPoints: [fileURLToPath(entry)],
  bundle: true,
  platform: "browser",
  format: "cjs",
  target: "es2022",
  write: false,
  minify: true
});
await mkdir("dist", { recursive: true });
await writeFile(
  "dist/runtime.js",
  `export default ${JSON.stringify(result.outputFiles[0].text)};\n`
);
await copyFile(new URL("../LICENSE", entry), "dist/SVGO-LICENSE");
