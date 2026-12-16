import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const options = {
  entryPoints: ["src/index.ts"], bundle: true, minifySyntax: true,
  platform: "browser", conditions: ["workerd"], format: "esm", target: "es2022",
  external: ["safe-bash-checksum-engine/*", "safe-bash-byte-codec-engine",
    "safe-bash-compression-engine/*", "@poe-code/pdf-ast", "@poe-code/safe-fs", "@poe-code/safe-fs/*"]
};
await build({ ...options, outfile: "dist/index.js" });
await build({ ...options, outfile: "dist/index.bun.js", plugins: [{
  name: "deferred-heif",
  setup(builder) {
    builder.onResolve({ filter: /heif-codec\.js$/ }, () => ({ path: "./codecs/heif-codec.js", external: true }));
  }
}] });
await mkdir("dist/codecs/heif-runtime", { recursive: true });
// The generated runtime is already JavaScript. Skip Bun's first-use transpiler,
// which otherwise temporarily duplicates this large module even with --smol.
await writeFile("dist/codecs/heif-runtime/runtime.js", "// @bun\n" +
  await readFile("src/codecs/heif-runtime/runtime.js", "utf8"));
await copyFile("src/codecs/heif-runtime/runtime.d.ts", "dist/codecs/heif-runtime/runtime.d.ts");
for (const entry of ["portable", "index.browser"]) {
  await writeFile(`dist/${entry}.js`, 'export * from "./index.js";\nexport { default } from "./index.js";\n');
}
