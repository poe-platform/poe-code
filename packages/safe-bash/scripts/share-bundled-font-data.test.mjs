import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, mock, test } from "node:test";
import vm from "node:vm";
import { createFsFromVolume, Volume } from "memfs";
import ts from "typescript";
import { shareBundledFontData } from "./share-bundled-font-data.mjs";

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

function evaluate(source, blocks) {
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } });
  const context = { exports: {}, require: () => ({ CJK_FONT_BLOCKS: blocks }) };
  vm.runInNewContext(outputText, context);
  return context.exports;
}

afterEach(() => mock.restoreAll());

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
