import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import binaryen from 'binaryen';

const module = binaryen.readBinary(readFileSync(new URL('../target/wasm32-unknown-unknown/release/git_rust.wasm', import.meta.url)));
// Lower bulk copies to loops so their work also has bounded checkpoints.
module.runPasses(['llvm-memory-copy-fill-lowering']);
// Instrument the compiled engine, including its parser, codecs and allocator.
// Refusal traps immediately. Embedders must discard that instance: Rust cannot
// unwind a WASM trap, so calling its allocator again would reuse interrupted state.
const fields = {
  Block: ['children'], If: ['condition', 'ifTrue', 'ifFalse'], Loop: ['body'],
  Break: ['condition', 'value'], Switch: ['condition', 'value'], Call: ['operands'],
  CallIndirect: ['target', 'operands'], LocalGet: [], LocalSet: ['value'], GlobalGet: [],
  GlobalSet: ['value'], Load: ['ptr'], Store: ['ptr', 'value'], Const: [], Unary: ['value'],
  Binary: ['left', 'right'], Select: ['ifTrue', 'ifFalse', 'condition'], Drop: ['value'],
  Return: ['value'], Nop: [], Unreachable: [], MemorySize: [], MemoryGrow: ['delta'],
  MemoryInit: ['dest', 'offset', 'size'], DataDrop: [], MemoryCopy: ['dest', 'source', 'size'],
  MemoryFill: ['dest', 'value']
};
const children = new Map(Object.entries(fields).map(([name, keys]) => [binaryen[name + 'Id'], keys]));
module.addFunctionImport('git_work', 'git_host', 'check_budget', binaryen.none, binaryen.i32);
const check = () => module.if(module.i32.eqz(module.call('git_work', [], binaryen.i32)), module.unreachable());
function meter(ref) {
  if (!ref) return;
  assert.equal(typeof ref, 'number', 'Invalid Git WASM expression reference: ' + ref);
  const id = binaryen.getExpressionId(ref), keys = children.get(id);
  assert.ok(keys, 'Unsupported Git WASM expression ' + id);
  if (keys.length === 0) return;
  const info = binaryen.getExpressionInfo(ref);
  for (const key of keys) for (const child of Array.isArray(info[key]) ? info[key] : [info[key]]) meter(child);
  if (info.id === binaryen.LoopId) {
    binaryen._BinaryenLoopSetBody(ref, module.block(null, [check(), info.body], binaryen.getExpressionType(info.body)));
  }
}
try {
  for (let index = 0; index < module.getNumFunctions(); index++) {
    const fn = module.getFunctionByIndex(index), info = binaryen.getFunctionInfo(fn);
    if (!info.body) continue;
    meter(info.body);
    binaryen.Function.setBody(fn, module.block(null, [check(), info.body], binaryen.getExpressionType(info.body)));
  }
  assert.ok(module.validate(), 'Invalid metered Git WASM');
  // Retain function names for engine diagnostics, including checkpoint failures.
  binaryen.setDebugInfo(true);
  mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
  // Admit the actual initial pages before the host instantiates this module.
  module.addCustomSection('git.memory', new TextEncoder().encode(String(module.getMemoryInfo().initial * 65536)));
  writeFileSync(new URL('../dist/git_rust.wasm', import.meta.url), module.emitBinary());
} finally { module.dispose(); }
