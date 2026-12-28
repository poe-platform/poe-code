import fs from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { buildSync } from "esbuild";
import { CJK_FONT_BLOCKS } from "../src/cjk-blocks.js";
import { createCjkPatch } from "./cjk-patch.mjs";

const root = new URL("../", import.meta.url);

export async function buildFonts() {
  const bytes = fs.readFileSync(new URL("../pdf-ast-rust/src/fonts/DocumentCjkFallback.ttf", root));
  const patch = await createCjkPatch(CJK_FONT_BLOCKS, bytes);
  const compressed = deflateSync(patch, { level: 9 });
  const result = buildSync({
    entryPoints: [fileURLToPath(new URL("src/index.js", root))],
    bundle: true, platform: "neutral", format: "esm", target: "es2022",
    external: ["./cjk-data.js", "./cjk-blocks.js"], minifyWhitespace: true, write: false
  });
  fs.mkdirSync(new URL("dist", root), { recursive: true });
  fs.writeFileSync(new URL("dist/cjk-data.js", root), "export default " + JSON.stringify({
    length: bytes.length, decodedLength: patch.length, base64: compressed.toString("base64")
  }) + ";\n");
  fs.writeFileSync(new URL("dist/index.js", root), result.outputFiles[0].text);
  fs.copyFileSync(new URL("src/index.d.ts", root), new URL("dist/index.d.ts", root));
  for (const name of ["cjk-blocks.js", "cjk-blocks.d.ts"]) fs.copyFileSync(new URL("src/" + name, root), new URL("dist/" + name, root));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildFonts();
