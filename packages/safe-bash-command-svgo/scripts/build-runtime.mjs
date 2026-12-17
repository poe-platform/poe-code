import { build } from "esbuild";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const entry = import.meta.resolve("svgo/browser");
const result = await build({
  stdin: {
    contents: `export * from ${JSON.stringify(fileURLToPath(entry))}; export {decodeSVGDatauri, encodeSVGDatauri} from ${JSON.stringify(fileURLToPath(new URL("../lib/svgo/tools.js", entry)))};`,
    resolveDir: process.cwd()
  },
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
  `export const version = ${JSON.stringify(JSON.parse(await readFile(new URL("../package.json", entry), "utf8")).version)};\nexport default ${JSON.stringify(result.outputFiles[0].text)};\n`
);
await copyFile(new URL("../LICENSE", entry), "dist/SVGO-LICENSE");
