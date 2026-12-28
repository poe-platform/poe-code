import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minify } from "terser";

export async function compactRuntimeJavaScript(packageDir) {
  async function visit(directory, module) {
    const manifest = path.join(directory, "package.json");
    if (fs.existsSync(manifest)) module = JSON.parse(fs.readFileSync(manifest, "utf8")).type === "module";
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filename, module);
      else if (entry.isFile() && [".js", ".mjs", ".cjs"].includes(path.extname(entry.name))) {
        const source = fs.readFileSync(filename, "utf8");
        const result = await minify({[filename]: source}, {
          module: entry.name.endsWith(".mjs") || (!entry.name.endsWith(".cjs") && module),
          compress: false, mangle: false, format: {comments: "all"},
        });
        if (Buffer.byteLength(result.code) < Buffer.byteLength(source)) fs.writeFileSync(filename, result.code);
      }
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
  await visit(path.join(packageDir, "dist"), manifest.type === "module");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await compactRuntimeJavaScript(process.argv[2]);
}
