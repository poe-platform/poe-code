import { expect, it, vi } from "vitest";
import { parseExecutableModule, parseSourceModule } from "./parser.js";
import { run } from "../run.js";
import { dump } from "../dump.js";
import { declareHostOperation } from "../interp/host-bridge.js";

it.each([
  '1 "in" 2',
  '1 ";" 2',
  '1 "}" 2',
  '";" 2',
  'if (true) ";" else 2;',
  'const a = 1 const b = 2;',
  'return 1 return 2;',
  'function f() { 1 "in" 2; }',
  '"use strict"; delete (x);',
  'delete x;',
  'function f(eval) {}',
  'const f = (arguments) => 1;',
  'let eval = 1;',
  'eval = 1;',
  '010;',
  '"\\1";',
  'export default 1 2;',
  'export default (class {}) 1;',
  'export default (class C {}) 1;',
  '\\u0065xport default 1;',
  'export d\\u0065fault 1;',
  'export const a = 1 const b = 2;',
  'import { value } from "api" return value;',
  'import { eval } from "api";',
  'import { value, value } from "api";',
  'import { value } from "api"; let value;'
])("rejects invalid executable syntax before invoking capabilities: %s", async source => {
  expect(() => parseExecutableModule(source)).toThrow();
  const effect = vi.fn();
  await expect(run(`effect(); ${source}`, { bindings: { effect } })).rejects.toThrow();
  expect(effect).not.toHaveBeenCalled();
});

it.each<[string, number | undefined]>([
  ['1\nreturn 2', 2],
  ['const a = 1\nconst b = 2\nreturn a + b', 3],
  ['return\n1', undefined],
  ['return;', undefined],
  ['return await Promise.resolve(3)', 3],
  ['const f = async () => await 4; return await f()', 4]
])("preserves valid executable statements: %s", async (source, returnValue) => {
  expect(() => parseExecutableModule(source)).not.toThrow();
  const result = await run(source);
  expect(result.ok).toBe(true);
  expect(result.returnValue).toBe(returnValue);
});

it.each(['import .meta', 'import\n.meta', 'import/*comment*/.meta'])(
  "accepts whitespace between import.meta tokens: %s", async expression => {
    expect(() => parseExecutableModule(expression)).not.toThrow();
    expect(await run(`return typeof ${expression};`)).toMatchObject({ ok: true, returnValue: "object" });
  }
);

it.each([parseExecutableModule, parseSourceModule])("checks default export class separators", parse => {
  for (const source of ['export default (class {}) 1;', 'export default (class C {}) 1;'])
    expect(() => parse(source)).toThrow();
  for (const source of ['export default class {} 1;', 'export default class C {} 1;',
    'export default (class {})\n1;', 'export default (class C {}); 1;'])
    expect(() => parse(source)).not.toThrow();
});

it.each([
  'import { value } from "api"; return value;',
  'import * as api from "api"; return api.value;',
  'import value from "api"; return value;',
  'import { eval as value } from "api"\nreturn value;'
])("preserves top-level host capability imports: %s", async source => {
  expect(await run(source, { modules: { api: { value: 7, default: 7, eval: 7 } } }))
    .toMatchObject({ ok: true, returnValue: 7 });
});

it("preserves explicitly admitted import specifiers", async () => {
  expect(await run('import { value } from "./api"; return value;', {
    importSpecifiers: ["./api"], modules: { "./api": { value: 7 } }
  })).toMatchObject({ ok: true, returnValue: 7 });
});

it.each([
  'function f() { import { value } from "api"; }',
  '{ import { value } from "api"; }'
])("rejects imports outside the top-level statement list: %s", source => {
  expect(() => parseExecutableModule(source)).toThrow();
});

it("restores a bare return after an await without replaying completed statements", async () => {
  const source = 'effect(); await wait(); return\n42;';
  const effect = vi.fn();
  let finish!: () => void;
  const original = run(source, { bindings: {
    effect,
    wait: declareHostOperation(() => new Promise<void>(resolve => { finish = resolve; }), "re-issue")
  } });
  const checkpoint = JSON.parse(await dump(original));
  finish();
  expect((await original).ok).toBe(true);
  expect(effect).toHaveBeenCalledTimes(1);
  effect.mockClear();
  const result = await run(source, { snapshot: checkpoint, bindings: {
    effect, wait: declareHostOperation(() => Promise.resolve(), "re-issue")
  } });
  expect(result.ok).toBe(true);
  expect(result.returnValue).toBeUndefined();
  expect(effect).not.toHaveBeenCalled();
});
