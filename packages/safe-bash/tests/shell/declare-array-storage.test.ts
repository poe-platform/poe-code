import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const [initialize, declare, scope] of [
  ["a=(sentinel middle tail)", "declare -a a", "global"],
  ["declare -A a=([0]=sentinel [1]=middle [2]=tail)", "declare -A a", "global"],
  ["local -a a=(sentinel middle tail)", "local -a a", "local"],
  ["a=(sentinel middle tail); declare -n ref=a", "declare -a ref", "global"],
] as const) {
  test(`unchanged ${declare} preserves array storage (${scope})`, async context => {
    const { shell, commands } = setup();
    context.after(() => shell.dispose());
    let measuring = false;
    let scans = 0;
    commands.register({ name: "measure", execute({ args }) {
      measuring = args[0] === "start";
      return { exitCode: 0 };
    } });
    for (const method of [Symbol.iterator, "entries", "keys", "values", "forEach"] as const) {
      const original = Map.prototype[method];
      context.after(() => { Object.defineProperty(Map.prototype, method, { value: original }); });
      Object.defineProperty(Map.prototype, method, { value: function(this: Map<unknown, unknown>, ...args: unknown[]) {
        if (measuring && (this.get(0) as { text?: { shellValue?: unknown } } | undefined)?.text?.shellValue === "sentinel") scans++;
        return Reflect.apply(original, this, args);
      } });
    }
    const script = `${initialize}; measure start; for i in {1..8}; do ${declare} || exit 1; done; measure stop; say "\${#a[@]} \${a[0]} \${a[2]}"`;
    const result = await shell.exec(scope === "local" ? `f() { ${script}; }; f` : script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "3 sentinel tail\n");
    assert.equal(scans, 0, "unchanged declarations must not scan array elements");
  });
}

for (const [name, script, stdout] of [
  ["new local", 'a=(outer tail); f() { declare -a a; say "${#a[@]}"; a=(inner); }; f; say "${a[@]}"', "0\nouter tail\n"],
  ["inherited local", 'a=(outer tail); f() { local -Ia a; declare -a a; a[0]=inner; say "${a[@]}"; }; f; say "${a[@]}"', "inner tail\nouter tail\n"],
  ["attribute changes", 'a=(old tail); declare -au a; a[0]=new; declare -a +u a; a[1]=lower; declare -ax a; declare -a +x a; declare -p a', 'declare -a a=([0]="NEW" [1]="lower")\n'],
  ["readonly attribute", 'a=(old tail); declare -ar a; declare -p a', 'declare -ar a=([0]="old" [1]="tail")\n'],
  ["scalar initializer", 'a=(old tail); declare -a a=new; say "${a[@]}"', "new tail\n"],
  ["element initializer", 'a=(old tail); declare -a a[1]=new; say "${a[@]}"', "old new\n"],
  ["compound initializer", 'a=(old tail); declare -a a=(new); say "${a[@]}"', "new\n"],
  ["multiple names", 'a=(old tail); declare -a a b=(new); say "${a[@]} ${b[@]}"', "old tail new\n"],
] as const) {
  test(`array redeclaration retains ${name} behavior`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

for (const [initialize, declaration] of [
  ["a=(old tail)", "declare -A a"],
  ["declare -A a=([key]=old)", "declare -a a"],
] as const) {
  test(`unchanged declaration still rejects array kind conversion: ${declaration}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${initialize}; ${declaration}`);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("cannot convert array kind"), result.stderr);
  });
}
