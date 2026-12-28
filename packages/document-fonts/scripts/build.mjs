import fs from "node:fs";
import { deflateRawSync, deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { buildSync } from "esbuild";
import { Zip, ZipPassThrough } from "fflate";
import { CJK_FONT_BLOCKS } from "../src/cjk-blocks.js";
import { createCjkPatch } from "./cjk-patch.mjs";

const root = new URL("../", import.meta.url);

export async function buildFonts() {
  const bytes = fs.readFileSync(new URL("../pdf-ast-rust/src/fonts/DocumentCjkFallback.ttf", root));
  const patch = await createCjkPatch(CJK_FONT_BLOCKS, bytes);
  const compressed = deflateSync(patch, { level: 9 });
  const result = buildSync({
    entryPoints: ["index", "decode"].map(name => fileURLToPath(new URL("src/" + name + ".js", root))),
    outdir: fileURLToPath(new URL("dist", root)), splitting: true,
    bundle: true, platform: "neutral", format: "esm", target: "es2022",
    external: ["./cjk-data.js", "./cjk-blocks.js"], minifyWhitespace: true, write: false
  });
  fs.rmSync(new URL("dist", root), { recursive: true, force: true });
  fs.mkdirSync(new URL("dist/latin", root), { recursive: true });
  fs.writeFileSync(new URL("dist/cjk-data.js", root), "export default " + JSON.stringify({
    length: bytes.length, decodedLength: patch.length, base64: compressed.toString("base64")
  }) + ";\n");
  for (const output of result.outputFiles) fs.writeFileSync(output.path, output.text);
  for (const name of ["index.d.ts", "decode.d.ts", "latin.d.ts", "cjk-blocks.js", "cjk-blocks.d.ts"]) {
    fs.copyFileSync(new URL("src/" + name, root), new URL("dist/" + name, root));
  }
  for (const name of fs.readdirSync(new URL("assets", root)).sort()) {
    if (!name.endsWith(".ttf")) continue;
    const font = fs.readFileSync(new URL("assets/" + name, root));
    const chunks = [];
    const archive = new Zip((error, chunk) => {
      if (error) throw error;
      chunks.push(chunk);
    });
    const entry = new ZipPassThrough("font.ttf");
    entry.compression = 8;
    entry.mtime = new Date(1980, 0, 1);
    entry.process = (chunk, final) => entry.ondata(null, deflateRawSync(chunk, { level: 9, memLevel: 6 }), final);
    archive.add(entry);
    entry.push(font, true);
    archive.end();
    fs.writeFileSync(new URL("dist/latin/" + name.slice(0, -4) + ".js", root), "export default " + JSON.stringify({
      size: font.length, zip: Buffer.concat(chunks).toString("base64")
    }) + ";\n");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildFonts();
