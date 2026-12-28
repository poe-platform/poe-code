import { build } from "esbuild";
import { copyFile, readFile, writeFile } from "node:fs/promises";

const options = {
  entryPoints: ["src/index.ts"], bundle: true, minifySyntax: true, minifyWhitespace: true,
  platform: "browser", conditions: ["workerd"], format: "esm", target: "es2022",
  external: ["safe-bash-svg-engine/rasterizer", "safe-bash-checksum-engine/*", "safe-bash-byte-codec-engine",
    "safe-bash-compression-engine/*", "@poe-code/pdf-ast", "@poe-code/safe-fs", "@poe-code/safe-fs/*"]
};
const portable = await build({ ...options, splitting: true, outdir: "dist", metafile: true,
  entryPoints: { index: "src/index.ts", "codecs/heif-runtime/runtime": "src/codecs/heif-runtime/runtime.js" }
});
// Bun must load the shared generated runtime without transpiling it again.
for (const filename of Object.keys(portable.metafile.outputs)) {
  await writeFile(filename, "// @bun\n" + await readFile(filename, "utf8"));
}
// Local ESM bridges resolve import-only PDF exports before Bun's synchronous require.
await writeFile("dist/pdf.bun.js", 'export * from "@poe-code/pdf-ast";\n');
await writeFile("dist/pdf-image.bun.js", 'export * from "@poe-code/pdf-ast/image";\n');
// Keep literal require calls outside esbuild's ESM require shim so Bun can
// discover both bridges when compiling a standalone executable.
await writeFile("dist/pdf-runtime.bun.js", `
export const loadPdf = () => require("./pdf.bun.js");
export const loadPdfImage = () => require("./pdf-image.bun.js");
`);
await build({ ...options, outfile: "dist/index.bun.js", plugins: [{
  name: "deferred-pdf",
  setup(builder) {
    builder.onResolve({ filter: /pdf-runtime\.js$/ }, () => ({ path: "./pdf-runtime.bun.js", external: true }));
  }
}, {
  name: "deferred-heif",
  setup(builder) {
    builder.onResolve({ filter: /heif-codec\.js$/ }, () => ({ path: "./codecs/heif-codec.js", external: true }));
  }
}] });
await copyFile("src/codecs/heif-runtime/runtime.d.ts", "dist/codecs/heif-runtime/runtime.d.ts");
for (const entry of ["portable", "index.browser"]) {
  await writeFile(`dist/${entry}.js`, 'export * from "./index.js";\nexport { default } from "./index.js";\n');
}
