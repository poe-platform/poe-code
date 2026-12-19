import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ts from "typescript";
import binaryen from "binaryen";

const root = new URL("../", import.meta.url);
const require = createRequire(import.meta.url);
const module = binaryen.readBinary(await readFile(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
// Bound every instance, including decoded images, filters and expanded <use> trees.
const memory = module.getMemoryInfo();
const segments = Array.from({ length: module.getNumMemorySegments() }, (_, index) => {
  const segment = module.getMemorySegmentInfo(String(index));
  return { offset: module.i32.const(segment.offset ?? 0), data: new Uint8Array(segment.data), passive: segment.passive };
});
module.setMemory(memory.initial, 4096, null, segments, false, false);
module.addFunctionImport("svgReserve", "svg", "reserve", binaryen.i32, binaryen.i32);
module.addGlobal("svgFuel", binaryen.i32, true, module.i32.const(0));
module.addGlobalExport("svgFuel", "svgFuel");
const charge = () => module.block(null, [
  module.global.set("svgFuel", module.i32.sub(module.global.get("svgFuel", binaryen.i32), module.i32.const(1))),
  module.if(module.i32.lt_s(module.global.get("svgFuel", binaryen.i32), module.i32.const(0)), module.unreachable())
]);
const fields = {
  Block: ["children"], If: ["condition", "ifTrue", "ifFalse"], Loop: ["body"], Break: ["condition", "value"],
  Switch: ["condition", "value"], Call: ["operands"], CallIndirect: ["target", "operands"], LocalGet: [], LocalSet: ["value"],
  GlobalGet: [], GlobalSet: ["value"], Load: ["ptr"], Store: ["ptr", "value"], Const: [], Unary: ["value"], Binary: ["left", "right"],
  Select: ["ifTrue", "ifFalse", "condition"], Drop: ["value"], Return: ["value"], Nop: [], Unreachable: [], MemorySize: [],
  MemoryGrow: ["delta"], MemoryInit: ["dest", "offset", "size"], DataDrop: [], MemoryCopy: ["dest", "source", "size"], MemoryFill: ["dest", "value", "size"]
};
const children = new Map(Object.entries(fields).map(([name, keys]) => [binaryen[name + "Id"], keys]));
function visit(ref) {
  if (!ref) return;
  const info = binaryen.getExpressionInfo(ref), keys = children.get(info.id);
  if (!keys) throw new Error("Unsupported SVG WASM expression " + info.id);
  for (const key of keys) for (const child of Array.isArray(info[key]) ? info[key] : [info[key]]) visit(child);
  if (info.id === binaryen.MemoryGrowId) binaryen._BinaryenMemoryGrowSetDelta(ref, module.call("svgReserve", [info.delta], binaryen.i32));
  if (info.id === binaryen.LoopId) binaryen._BinaryenLoopSetBody(ref, module.block(null, [charge(), info.body], binaryen.getExpressionType(info.body)));
}
for (let index = 0; index < module.getNumFunctions(); index++) {
  const fn = module.getFunctionByIndex(index), info = binaryen.getFunctionInfo(fn);
  if (!info.body) continue;
  visit(info.body);
  binaryen.Function.setBody(fn, module.block(null, [charge(), info.body], binaryen.getExpressionType(info.body)));
}
if (!module.validate()) throw new Error("Invalid bounded SVG WASM");
const wasm = Buffer.from(module.emitBinary());
module.dispose();
await mkdir(new URL("dist/", root), { recursive: true });
await writeFile(new URL("dist/renderer.wasm", root), wasm);
const decoder = `function decodeAsset(text) {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
`;
await writeFile(new URL("dist/module.js", root), `${decoder}const asset = ${JSON.stringify(wasm.toString("base64"))};\nlet module, compiled;\nexport async function loadWasm() { return compiled ?? (module ??= WebAssembly.compile(decodeAsset(asset)).then(value => compiled = value)); }\nexport function loadWasmSync() { return compiled ??= new WebAssembly.Module(decodeAsset(asset)); }\n`);
await writeFile(new URL("dist/module.workerd.js", root), 'import module from "./renderer.wasm";\nexport async function loadWasm() { return module; }\nexport function loadWasmSync() { return module; }\n');
const glue = await readFile(new URL("index.mjs", new URL("file://" + require.resolve("@resvg/resvg-wasm"))), "utf8");
const parsed = ts.createSourceFile("resvg.mjs", glue, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const exports = parsed.statements.filter(ts.isExportDeclaration);
if (exports.length !== 1) throw new Error("Unexpected resvg exports");
const body = glue.slice(0, exports[0].getStart()) + glue.slice(exports[0].end);
// Each render owns its glue heap and WASM instance, including after a budget trap.
await writeFile(new URL("dist/renderer.js", root), `// resvg-wasm 2.6.2, MPL-2.0. See LICENSE.resvg and NOTICE.resvg.\nexport function createRenderer(module, onAllocation) {\n${body}\nconst imports = __wbg_get_imports();\nimports.svg = { reserve(pages) { const count = pages >>> 0; if (count && count <= 4096) onAllocation?.(count * 65536); return pages; } };\nonAllocation?.(${memory.initial * 65536});\n__wbg_finalize_init(new WebAssembly.Instance(module, imports), module);\ninitialized = true;\nreturn { Resvg: Resvg2, budget(value) { wasm.svgFuel.value = value; } };\n}\n`);
await writeFile(new URL("dist/renderer.d.ts", root), `export declare function createRenderer(module: WebAssembly.Module, onAllocation?: (bytes: number) => void): {
  Resvg: new (source: string, options?: { dpi: number; fitTo?: { mode: "zoom"; value: number }; font: { fontBuffers: Uint8Array[]; defaultFontSize: number; defaultFontFamily: string; sansSerifFamily: string } }) => {
    width: number; height: number; imagesToResolve(): unknown[];
    free(): void;
    getBBox(): { x: number; y: number; width: number; height: number; free(): void } | undefined;
    render(): { width: number; height: number; pixels: Uint8Array; free(): void; asPng(): Uint8Array };
  };
  budget(value: number): void;
};\n`);
await writeFile(new URL("dist/module.d.ts", root), "export declare function loadWasm(): Promise<WebAssembly.Module>;\nexport declare function loadWasmSync(): WebAssembly.Module;\n");
const font = await readFile(new URL("assets/LiberationSans-Regular.ttf", root));
const dejavu = await readFile(new URL("assets/DejaVuSans.ttf", root));
const dejavuBold = await readFile(new URL("assets/DejaVuSans-Bold.ttf", root));
await writeFile(new URL("dist/font.js", root), `${decoder}export const font = decodeAsset(${JSON.stringify(font.toString("base64"))});\nexport const fonts = [font, decodeAsset(${JSON.stringify(dejavu.toString("base64"))}), decodeAsset(${JSON.stringify(dejavuBold.toString("base64"))})];\n`);
await writeFile(new URL("dist/font.d.ts", root), "export declare const font: Uint8Array;\nexport declare const fonts: Uint8Array[];\n");
for (const name of ["LICENSE.DejaVu", "LICENSE.Liberation", "LICENSE.resvg", "NOTICE.resvg"]) await copyFile(new URL("assets/" + name, root), new URL("dist/" + name, root));
