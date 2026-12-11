import { readFile } from "node:fs/promises";
import type { Plugin } from "esbuild";

export function wasmVmFixture() {
  const wasmModules: WebAssembly.Module[] = [];
  const plugin: Plugin = {
    name: "precompiled-vm-wasm",
    setup(builder) {
      builder.onLoad({ filter: /\.wasm$/ }, async args => {
        const module = await WebAssembly.compile(await readFile(args.path));
        const slot = wasmModules.push(module) - 1;
        return { contents: `export default wasmModules[${slot}];`, loader: "js" };
      });
    },
  };
  return { wasmModules, plugin };
}
