import { expect, it } from "vitest";
import { run } from "../../run.js";
import { serialize, type RuntimeSnapshotValue } from "../../snapshot/serialize.js";
import { restore } from "../../snapshot/restore.js";
import { isSandboxClosure } from "../values.js";

// Recorded Node function lengths; name and length are nonwritable, nonenumerable and configurable.
const methods = {"at":1,"charAt":1,"charCodeAt":1,"codePointAt":1,"concat":1,"endsWith":1,"includes":1,"indexOf":1,"isWellFormed":0,"lastIndexOf":1,"localeCompare":1,"match":1,"matchAll":1,"normalize":0,"padEnd":1,"padStart":1,"repeat":1,"replace":2,"replaceAll":2,"slice":2,"search":1,"split":2,"startsWith":1,"substr":2,"substring":2,"toLowerCase":0,"toUpperCase":0,"toLocaleLowerCase":0,"toLocaleUpperCase":0,"toWellFormed":0,"trim":0,"trimEnd":0,"trimStart":0};

it("matches recorded function metadata for String.prototype methods", async () => {
  const source = `return [${Object.keys(methods).map(name => {
    const path = `String.prototype[${JSON.stringify(name)}]`;
    return `[${path}.name,${path}.length,...['name','length'].map(key=>{const d=Object.getOwnPropertyDescriptor(${path},key);return [d.writable,d.enumerable,d.configurable]})]`;
  }).join(",")}]`;
  const expected = Object.entries(methods).map(([name, length]) =>
    [name, length, [false, false, true], [false, false, true]]
  );
  const result = await run(source);
  if (!result.ok) throw result.error;
  expect(result.returnValue).toEqual(expected);
});

it.each(Object.keys(methods))("restores mutable properties on String.prototype.%s", async name => {
  const source = `const f=String.prototype[${JSON.stringify(name)}];f.marker={value:7};f.self=f;return ()=>[f===String.prototype[${JSON.stringify(name)}],f.self===f,f.marker.value]`;
  const result = await run(source);
  if (!result.ok) throw result.error;
  const saved = serialize({ source, currentAstNodeId: 1, scopeChain: [{ id: "module", bindings: { reader: result.returnValue as RuntimeSnapshotValue } }], callStack: [], pendingPromises: [], moduleBindings: {} });
  const restored = restore(JSON.parse(JSON.stringify(saved)), { source });
  const binding = restored.currentScope.lookup("reader");
  if (!binding.found || !isSandboxClosure(binding.value)) throw new Error("Missing reader");
  expect(await binding.value.call([])).toEqual([true, true, 7]);
});
