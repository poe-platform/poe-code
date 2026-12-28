import fs from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { buildSync } from "esbuild";

const root = new URL("../", import.meta.url);

export function buildFonts() {
  const bytes = fs.readFileSync(new URL("../pdf-ast-rust/src/fonts/DocumentCjkFallback.ttf", root));
  const compressed = brotliCompressSync(bytes, { params: {
    [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24
  } });
  const result = buildSync({
    entryPoints: [fileURLToPath(new URL("src/index.js", root))],
    bundle: true, platform: "neutral", format: "esm", target: "es2022",
    external: ["./cjk-data.js"], minifyWhitespace: true, write: false
  });
  fs.mkdirSync(new URL("dist", root), { recursive: true });
  fs.writeFileSync(new URL("dist/cjk-data.js", root), "export default " + JSON.stringify({
    length: bytes.length, base64: compressed.toString("base64")
  }) + ";\n");
  fs.writeFileSync(new URL("dist/index.js", root), result.outputFiles[0].text);
  fs.copyFileSync(new URL("src/index.d.ts", root), new URL("dist/index.d.ts", root));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildFonts();
