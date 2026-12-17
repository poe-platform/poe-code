import { build } from "esbuild";
import { writeFile } from "node:fs/promises";

const options = {
  bundle: true, minify: true, platform: "browser", format: "esm", target: "es2022"
};
const runtimes = ["runtime", "x264-encoder"];
for (const name of runtimes) {
  // Already-generated JavaScript: avoid Bun's memory-heavy first-use transpilation.
  await build({ ...options, entryPoints: [`vendor/${name}.js`], outfile: `dist/vendor/${name}.js`,
    banner: { js: "// @bun" } });
  // Literal requires must stay outside esbuild's ESM require shim so Bun can
  // discover the runtimes when bundling or compiling a standalone executable.
  await writeFile(`dist/vendor/${name}.bun.js`,
    `export default options => require("./${name}.js").default(options);\n`);
}
for (const bun of [false, true]) {
  await build({ ...options, entryPoints: ["src/index.ts"], outfile: `dist/index${bun ? ".bun" : ""}.js`,
    plugins: [{
      name: "codec-runtimes",
      setup(builder) {
        builder.onResolve({ filter: /^\.\.\/vendor\// }, ({ path }) => {
          const name = runtimes.find(name => path === `../vendor/${name}.js`);
          if (name) return { path: `./vendor/${name}${bun ? ".bun" : ""}.js`, external: true };
        });
      }
    }] });
}
