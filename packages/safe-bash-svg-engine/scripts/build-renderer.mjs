import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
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
// tiny-skia's highp source_over, source_over_rgba and tail stages keep fractional
// source bytes; its lowp equivalents approximate div255 as (v + 255) >> 8.
// Cairo composites rounded premultiplied bytes with round(v / 255). Validate
// the pinned, stripped WASM bodies before using their stage names/layouts.
const compositingStages = new Map([
  ["41", "fd2797588aedd79f85bf6fbaab0b94b38deca360e2ec81f192d21ce316190f30"],
  ["46", "0db1988e16d207e15ee7e21095bfd4d47d0e7a036f72d34caf25727bef2072f9"],
  ["341", "f47536b6ed69023082707381d78f7886458f0c598a9d226bd55a23ca1fd12b5b"],
  ["68", "b11e96d341bdd4b45b100f9ccfa94041daae17dcdd69ce4fa7db4b83ee71b374"],
  ["80", "bb27d5eba1c37920f2ab684a8a37959156e5d7ebe287970a16c1d7abe0c3ebf8"],
  ["114", "e2fadd8a90f9e2d0b31100c5f75f85be3a6940f7769982ae8079fd9b080f758a"],
]);
let roundedDivisions = 0;
let luminanceConversions = 0;
function visit(ref, integerCompositing = false) {
  if (!ref) return;
  const info = binaryen.getExpressionInfo(ref), keys = children.get(info.id);
  if (!keys) throw new Error("Unsupported SVG WASM expression " + info.id);
  for (const key of keys) for (const child of Array.isArray(info[key]) ? info[key] : [info[key]]) visit(child, integerCompositing);
  if (integerCompositing && info.id === binaryen.BinaryId && info.op === binaryen.ShrUInt32) {
    const shift = binaryen.getExpressionInfo(info.right), mask = binaryen.getExpressionInfo(info.left);
    if (shift.id === binaryen.ConstId && shift.value === 8 && mask.op === binaryen.AndInt32) {
      const bits = binaryen.getExpressionInfo(mask.right), sum = binaryen.getExpressionInfo(mask.left);
      if (bits.id === binaryen.ConstId && bits.value === 65280 && sum.op === binaryen.AddInt32) {
        const bias = binaryen.getExpressionInfo(sum.right);
        if (bias.id === binaryen.ConstId && bias.value === 255) {
          binaryen._BinaryenBinarySetOp(ref, binaryen.DivUInt32);
          binaryen._BinaryenBinarySetLeft(ref, module.i32.add(sum.left, module.i32.const(127)));
          binaryen._BinaryenBinarySetRight(ref, module.i32.const(255));
          roundedDivisions++;
        }
      }
    }
  }
  if (info.id === binaryen.UnaryId && info.op === binaryen.CeilFloat32) {
    const expressions = [], pending = [info.value];
    while (pending.length) {
      const expression = binaryen.getExpressionInfo(pending.pop());
      expressions.push(expression);
      for (const key of children.get(expression.id)) {
        for (const child of Array.isArray(expression[key]) ? expression[key] : [expression[key]]) if (child) pending.push(child);
      }
    }
    const constants = expressions.filter(expression => expression.id === binaryen.ConstId).map(expression => expression.value);
    if ([0.2126, 0.7152, 0.0722].every(value => constants.includes(Math.fround(value)))) {
      // tiny-skia normalizes/demultiplies RGB and rounds luminance upward.
      // Match librsvg's fixed-point conversion of premultiplied RGB bytes instead.
      // The pinned renderer's ceil subtree loads alpha from pixel + 3; RGB loads
      // precede it. Validate this structure so an upstream change fails the build.
      const loads = expressions.filter(expression => expression.id === binaryen.LoadId);
      if (loads.length !== 1 || loads[0].bytes !== 1 || loads[0].offset !== 0 || loads[0].isSigned) throw new Error("Unexpected SVG luminance alpha load");
      const pointer = binaryen.getExpressionInfo(loads[0].ptr);
      if (pointer.id !== binaryen.BinaryId || pointer.op !== binaryen.AddInt32) throw new Error("Unexpected SVG luminance pointer");
      const pixel = binaryen.getExpressionInfo(pointer.left), offset = binaryen.getExpressionInfo(pointer.right);
      if (pixel.id !== binaryen.LocalGetId || offset.id !== binaryen.ConstId || offset.value !== 3) throw new Error("Unexpected SVG luminance pixel");
      const channels = [14042, 47240, 4769].map((weight, offset) => module.i32.mul(
        module.i32.load8_u(offset, 1, module.local.get(pixel.index, binaryen.i32)), module.i32.const(weight)
      ));
      const alpha = module.i32.shr_u(module.i32.mul(
        module.i32.add(module.i32.add(channels[0], channels[1]), channels[2]), module.i32.const(255)
      ), module.i32.const(24));
      binaryen._BinaryenUnarySetOp(ref, binaryen.ConvertUInt32ToFloat32);
      binaryen._BinaryenUnarySetValue(ref, alpha);
      luminanceConversions++;
    }
  }
  if (info.id === binaryen.MemoryGrowId) binaryen._BinaryenMemoryGrowSetDelta(ref, module.call("svgReserve", [info.delta], binaryen.i32));
  if (info.id === binaryen.LoopId) binaryen._BinaryenLoopSetBody(ref, module.block(null, [charge(), info.body], binaryen.getExpressionType(info.body)));
}
for (let index = 0; index < module.getNumFunctions(); index++) {
  const fn = module.getFunctionByIndex(index), info = binaryen.getFunctionInfo(fn);
  if (!info.body) continue;
  const expected = compositingStages.get(info.name);
  const integerCompositing = ["68", "80", "114"].includes(info.name);
  const quantize = [];
  if (expected) {
    if (createHash("sha256").update(binaryen.emitText(info.body)).digest("hex") !== expected) throw new Error("Unexpected SVG compositing stage " + info.name);
    compositingStages.delete(info.name);
    if (!integerCompositing) for (let offset = 0; offset < 128; offset += 4) {
      quantize.push(module.f32.store(offset, 4, module.local.get(0, binaryen.i32), module.f32.div(
        module.f32.floor(module.f32.add(module.f32.mul(module.f32.load(offset, 4, module.local.get(0, binaryen.i32)), module.f32.const(255)), module.f32.const(0.5))),
        module.f32.const(255)
      )));
    }
  }
  visit(info.body, integerCompositing);
  binaryen.Function.setBody(fn, module.block(null, [charge(), ...quantize, info.body], binaryen.getExpressionType(info.body)));
}
if (compositingStages.size || roundedDivisions !== 192) throw new Error("Expected six SVG compositing stages and 192 rounded divisions");
if (luminanceConversions !== 1) throw new Error("Expected one SVG luminance conversion");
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
