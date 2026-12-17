import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import binaryen from "binaryen";

const root = new URL("../", import.meta.url);
const module = binaryen.readBinary(await readFile(new URL("vendor/libxml.wasm", root)));
module.setFeatures(binaryen.Features.All);
// Account for every function call and loop, including libxml2's validation and
// regular-expression engines. Unknown IR fails the build rather than going unmetered.
const fields = {
  Block: ["children"], If: ["condition", "ifTrue", "ifFalse"], Loop: ["body"],
  Break: ["condition", "value"], Switch: ["condition", "value"], Call: ["operands"],
  CallIndirect: ["target", "operands"], LocalGet: [], LocalSet: ["value"], GlobalGet: [],
  GlobalSet: ["value"], Load: ["ptr"], Store: ["ptr", "value"], Const: [], Unary: ["value"],
  Binary: ["left", "right"], Select: ["ifTrue", "ifFalse", "condition"], Drop: ["value"],
  Return: ["value"], Nop: [], Unreachable: [], MemorySize: [], MemoryGrow: ["delta"],
  MemoryInit: ["dest", "offset", "size"], DataDrop: [], MemoryCopy: ["dest", "source", "size"],
  MemoryFill: ["dest", "value", "size"]
};
const children = new Map(Object.entries(fields).map(([name, keys]) => [binaryen[name + "Id"], keys]));
module.addFunctionImport("xml_work", "xml", "work", binaryen.none, binaryen.none);
const charge = () => module.call("xml_work", [], binaryen.none);
function meter(ref) {
  if (!ref) return;
  const info = binaryen.getExpressionInfo(ref), keys = children.get(info.id);
  assert.ok(keys, "Unsupported XML WASM expression " + info.id);
  for (const key of keys) for (const child of Array.isArray(info[key]) ? info[key] : [info[key]]) meter(child);
  if (info.id === binaryen.LoopId)
    binaryen._BinaryenLoopSetBody(ref, module.block(null, [charge(), info.body], binaryen.getExpressionType(info.body)));
}
for (let index = 0; index < module.getNumFunctions(); index++) {
  const fn = module.getFunctionByIndex(index), info = binaryen.getFunctionInfo(fn);
  if (!info.body) continue;
  meter(info.body);
  binaryen.Function.setBody(fn, module.block(null, [charge(), info.body], binaryen.getExpressionType(info.body)));
}
// File reads and work checkpoints can suspend without a Worker or host process.
binaryen.setPassArgument("asyncify-imports", "xml.work,*");
module.runPasses(["asyncify"]);
assert.ok(module.validate(), "Invalid instrumented xmllint WASM");
const wasm = Buffer.from(module.emitBinary());
module.dispose();
await mkdir(new URL("dist/", root), { recursive: true });
await writeFile(new URL("dist/validation.wasm", root), wasm);
await copyFile(new URL("vendor/libxml.mjs", root), new URL("dist/validation.glue.js", root));
await writeFile(new URL("dist/validation.glue.d.ts", root), 'declare const create: (options: Record<string, unknown>) => Promise<unknown>;\nexport default create;\n');
await writeFile(new URL("dist/validation.module.js", root), `let module;\nexport function loadWasm() {\n  if (module) return module;\n  const raw = atob(${JSON.stringify(wasm.toString("base64"))});\n  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));\n  return module = new WebAssembly.Module(bytes);\n}\n`);
await writeFile(new URL("dist/validation.workerd.js", root), 'import module from "./validation.wasm";\nexport function loadWasm() { return module; }\n');
await copyFile(new URL("vendor/LICENSE.libxml2", root), new URL("dist/LICENSE.libxml2", root));
await copyFile(new URL("vendor/LICENSE.emscripten", root), new URL("dist/LICENSE.emscripten", root));
