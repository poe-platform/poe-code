import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, mock, test } from "node:test";
import vm from "node:vm";
import { createFsFromVolume, Volume } from "memfs";
import ts from "typescript";
import { shareBundledFontData, shareBundledPrintFontData } from "./share-bundled-font-data.mjs";

const root = "/package";
const canonical = root + "/dist/node_modules/@poe-code/pdf-ast/dist/fonts/cjk-font-data.js";
const target = root + "/dist/node_modules/safe-bash-command-dot/dist/index.js";
const encoded = "font-data".repeat(1024);
const row = `[123, ${JSON.stringify(encoded)}, { 42: 17 }]`;

function fixture(source) {
  const memory = createFsFromVolume(Volume.fromJSON({
    [canonical]: `export const CJK_FONT_BLOCKS = { "12": ${row} };`,
    [target]: source,
  }));
  for (const method of ["existsSync", "readFileSync", "writeFileSync"]) mock.method(fs, method, memory[method]);
  return memory;
}

function evaluate(source, blocks, requireModule) {
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } });
  const context = { exports: {}, require: requireModule ?? (() => ({ CJK_FONT_BLOCKS: blocks })) };
  vm.runInNewContext(outputText, context);
  return context.exports;
}

afterEach(() => mock.restoreAll());

test("shares identical spreadsheet print font payloads without replacing other values", () => {
  const directory = root + "/dist/node_modules/safe-bash-command-ssconvert/dist";
  const original = `export const defaultFontData = { Family: { Regular: {"size": 42, "zip": ${JSON.stringify(encoded)}}}};`;
  const chunk = `import './helpers.js'; const f = { Family: { Regular: {size: 42, zip: ${JSON.stringify(encoded)}}, Other: {size: 10, zip: 'different'}}}; export { f as defaultFontData };`;
  const filename = directory + "/chunks/default-font-data-ABC.js";
  const memory = createFsFromVolume(Volume.fromJSON({
    [directory + "/rendering/print/default-font-data.js"]: original,
    [filename]: chunk,
  }));
  for (const method of ["existsSync", "readFileSync", "writeFileSync", "readdirSync"]) mock.method(fs, method, memory[method]);
  shareBundledPrintFontData(root);
  const output = memory.readFileSync(filename, "utf8");
  assert.ok(!output.includes(encoded));
  const requireModule = name => name === "./helpers.js" ? {} : evaluate(original);
  assert.equal(JSON.stringify(evaluate(output, undefined, requireModule)), JSON.stringify(evaluate(chunk, undefined, requireModule)));
  shareBundledPrintFontData(root);
  assert.equal(memory.readFileSync(filename, "utf8"), output);
});

test("shares exact font strings while retaining independent arrays and glyph maps", () => {
  const original = `export const blocks = { 12: ${row}, 13: [9, "unmatched", {}] };`;
  const memory = fixture(original);
  const canonicalSource = memory.readFileSync(canonical, "utf8");
  shareBundledFontData(root);
  const output = memory.readFileSync(target, "utf8");
  assert.ok(output.length < original.length / 2);
  assert.ok(output.includes('"../../@poe-code/pdf-ast/dist/fonts/cjk-font-data.js"'));
  const blocks = evaluate(canonicalSource).CJK_FONT_BLOCKS;
  const result = evaluate(output, blocks).blocks;
  assert.equal(JSON.stringify(result), JSON.stringify(evaluate(original).blocks));
  assert.notEqual(result[12], blocks[12]);
  assert.notEqual(result[12][2], blocks[12][2]);
  result[12][2][42] = 99;
  assert.equal(blocks[12][2][42], 17);
  assert.equal(memory.readFileSync(canonical, "utf8"), canonicalSource);
  shareBundledFontData(root);
  assert.equal(memory.readFileSync(target, "utf8"), output);
});

test("shares esbuild module initialization without changing serialized functions or templates", () => {
  const serialized = `export function worker() { return {12: ${row}}; }`;
  const template = 'export const text = `a closing template before real code`;';
  const original = `const __esm = (f, r) => function() { return f && (r = f[Object.keys(f)[0]](f = 0)), r; };
let blocks;
const init = __esm({ "pdf-ast/dist/index.js"() { blocks = {12: ${row}}; } });
export function getBlocks() { init(); return blocks; }
${serialized}\n${template}`;
  const memory = fixture(original);
  shareBundledFontData(root);
  const output = memory.readFileSync(target, "utf8");
  assert.ok(output.includes(serialized));
  assert.ok(output.includes(template));
  const canonicalBlocks = evaluate(memory.readFileSync(canonical, "utf8")).CJK_FONT_BLOCKS;
  const before = evaluate(original), after = evaluate(output, canonicalBlocks);
  assert.equal(JSON.stringify(after.getBlocks()), JSON.stringify(before.getBlocks()));
  assert.notEqual(after.getBlocks()[12][2], canonicalBlocks[12][2]);
  assert.equal(after.worker.toString(), before.worker.toString());
  assert.equal(after.getBlocks(), after.getBlocks());
});

test("leaves unknown data and function contexts unchanged and tolerates an absent font package", () => {
  const source = `export const other = [1, "unknown", {}]; export const factory = () => ({12:${row}});`;
  const memory = fixture(source);
  shareBundledFontData(root);
  assert.equal(memory.readFileSync(target, "utf8"), source);
  memory.unlinkSync(canonical);
  shareBundledFontData(root);
  assert.equal(memory.readFileSync(target, "utf8"), source);
});

test("keeps module initializers nested inside serialized workers self-contained", () => {
  const serialized = `export function worker() {
    const init = __esm({ "worker-fonts"() { return { 12: ${row} }; } });
    return init();
  }`;
  const original = `const __esm = f => () => f[Object.keys(f)[0]]();
export const blocks = { 12: ${row} };
${serialized}`;
  const memory = fixture(original);
  shareBundledFontData(root);
  const output = memory.readFileSync(target, "utf8");
  assert.ok(output.includes(serialized));
  const canonicalBlocks = evaluate(memory.readFileSync(canonical, "utf8")).CJK_FONT_BLOCKS;
  const before = evaluate(original), after = evaluate(output, canonicalBlocks);
  assert.equal(JSON.stringify(after.blocks), JSON.stringify(before.blocks));
  assert.equal(JSON.stringify(after.worker()), JSON.stringify(before.worker()));
  assert.equal(after.worker.toString(), before.worker.toString());
});

const pdfRoot = root + "/dist/node_modules/@poe-code/pdf-ast";
const pdfTarget = pdfRoot + "/dist/index.js";

for (const initializer of [false, true]) test(`defers PDF CJK tables until fallback (module initializer: ${initializer})`, () => {
  const original = initializer
    ? `const __esm = f => () => f[Object.keys(f)[0]](); let minified;
       const init = __esm({ "fonts"() { minified = {12: ${row}}; } }); init();`
    : `const minified = {12: ${row}};`;
  const worker = `export function worker() { const minified = {12: ${row}}; return minified[12]; }`;
  const source = original + `
    export function outline(code, vertical = false) {
      if (code === 65) return ["Latin"];
      const data = minified[Math.floor(code / 256)];
      return data && [data[0], data[1], vertical ? data[2][42] : 42];
    }
    ${worker}`;
  const memory = fixture("");
  memory.writeFileSync(pdfTarget, source);
  const manifest = { type: "module", imports: { "#existing": "./existing.js" }, exports: { ".": "./dist/index.js" } };
  memory.writeFileSync(pdfRoot + "/package.json", JSON.stringify(manifest));
  shareBundledFontData(root);
  const output = memory.readFileSync(pdfTarget, "utf8");
  let loads = 0, reads = 0;
  const blocks = { 12: [123, encoded, { 42: 17 }] };
  Object.defineProperty(blocks[12], 1, { get() { reads++; return encoded; } });
  const after = evaluate(output, undefined, specifier => {
    if (specifier === "#pdf-cjk-blocks") return { getCjkFontBlocks() { loads++; return blocks; } };
    loads++;
    return { CJK_FONT_BLOCKS: blocks };
  });
  assert.equal(loads, 0, "import must not load canonical CJK data");
  assert.deepEqual(Array.from(after.outline(65)), ["Latin"]);
  assert.equal(loads, 0, "Latin must not load canonical CJK data");
  const before = evaluate(source);
  for (const vertical of [true, false]) {
    assert.equal(JSON.stringify(after.outline(12 * 256, vertical)), JSON.stringify(before.outline(12 * 256, vertical)));
    assert.equal(after.outline(0x10ffff, vertical), undefined);
  }
  assert.equal(loads, 1, "fallback reuses its table");
  assert.equal(reads, 1, "encoded strings are read only once");
  assert.equal(after.worker.toString(), before.worker.toString());
  const updated = JSON.parse(memory.readFileSync(pdfRoot + "/package.json", "utf8"));
  const mapping = updated.imports["#pdf-cjk-blocks"];
  assert.deepEqual(updated, { ...manifest, imports: { ...manifest.imports, "#pdf-cjk-blocks": {
    bun: "./dist/cjk-blocks.bun.js", default: "./dist/cjk-blocks.js"
  } } });
  for (const condition of ["bun", "default"]) {
    let required = 0;
    const loader = evaluate(memory.readFileSync(pdfRoot + "/" + mapping[condition], "utf8"), undefined, specifier => {
      assert.equal(specifier, "./fonts/cjk-font-data.js");
      required++;
      return { CJK_FONT_BLOCKS: blocks };
    });
    assert.equal(required, condition === "bun" ? 0 : 1);
    assert.equal(loader.getCjkFontBlocks(), blocks);
    assert.equal(required, 1);
  }
  shareBundledFontData(root);
  assert.equal(memory.readFileSync(pdfTarget, "utf8"), output);
});
