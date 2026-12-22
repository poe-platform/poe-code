import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { jobsExtension } from "../../src/shell/extensions/jobs/index.js";

function shell(context: { after(callback: () => Promise<void>): void }) {
  const instance = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) instance.register(command);
  context.after(() => instance.dispose());
  return instance;
}

test("compgen is a discoverable builtin and reads live shell namespaces", async t => {
  const instance = shell(t);
  const result = await instance.exec("type -t compgen; alias cg_alias=true; cg_function() { :; }; cg_variable=value; export cg_export; compgen -a cg_; compgen -A function cg_; compgen -v cg_; compgen -e cg_; unalias cg_alias; unset -f cg_function; compgen -a cg_; compgen -A function cg_");
  assert.equal(result.stdout, "builtin\ncg_alias\ncg_function\ncg_variable\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 1);
});

test("compgen word lists preserve duplicates and expand without pathname expansion", async t => {
  const result = await shell(t).exec("x='red blue'; compgen -W 'z a z *.txt {one,two} $x \"a b\"' ; compgen -W 'apple apricot pear' -X '*cot' -P '[' -S ']' ap");
  assert.equal(result.stdout, "z\na\nz\n*.txt\none\ntwo\nred\nblue\na b\n[apple]\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("compgen combines actions in Bash order independently of flag order", async t => {
  const result = await shell(t).exec("alias cg_alias=:; cg_function(){ :; }; cg_var=1; cg_array=(); export cg_export=1; compgen -A alias -A function -A variable -A export -A arrayvar cg_");
  assert.equal(result.stdout, "cg_alias\ncg_array\ncg_export\ncg_function\ncg_array\ncg_export\ncg_var\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("compgen distinguishes no request, no matches, and usage errors", async t => {
  const instance = shell(t);
  for (const source of ["compgen", "compgen word", "compgen --"]) assert.equal((await instance.exec(source)).exitCode, 0);
  assert.equal((await instance.exec("compgen -W ''")).exitCode, 1);
  assert.equal((await instance.exec("compgen -A imaginary")).exitCode, 2);
  assert.equal((await instance.exec("compgen -W")).exitCode, 2);
  assert.equal((await instance.exec("compgen -p")).exitCode, 2);
});

test("compgen -V replaces an indexed array without printing matches", async t => {
  const result = await shell(t).exec("values=(old stale); compgen -V values -W 'red blue red' r; declare -p values; compgen -V values -W ''; declare -p values");
  assert.equal(result.stdout, 'declare -a values=([0]="red" [1]="red")\ndeclare -a values=()\n');
  assert.equal(result.stderr, "");
});

test("compgen function and command callbacks use the shell interpreter", async t => {
  const result = await shell(t).exec("reply() { printf '%s:%s:%s\\n' \"$1\" \"$2\" \"$3\"; changed=yes; COMPREPLY=(other 'two words' ''); return 9; }; compgen -F reply prefix; printf 'changed=%s reply=%s\\n' \"$changed\" \"${COMPREPLY-unset}\"; compgen -C 'printf \"outside\\n\\nlast\\n\"; changed=no; :' prefix; printf '%s\\n' \"$changed\"");
  assert.equal(result.stdout, "compgen:prefix:\nother\ntwo words\n\nchanged=yes reply=unset\noutside\nlast\nyes\n");
  assert.match(result.stderr, /compgen: warning: -F option may not work as you expect/u);
  assert.match(result.stderr, /compgen: warning: -C option may not work as you expect/u);
  assert.equal(result.exitCode, 0);
});

for (const [source, expected] of [
  ["IFS=:; compgen -W 'a:b \"c:d\" e:f'", "a\nb c:d e\nf\n"],
  ["IFS=; compgen -W 'a b \"c d\"'", "a b c d\n"],
  ["compgen -W 'a;echo unsafe | cat & last'", "a;echo\nunsafe\n|\ncat\n&\nlast\n"],
  ["compgen -W '\"unterminated'", "unterminated\n"],
  ["compgen -W 'aaa aab abb' -X 'a@(aa|bb)'", "aaa\naab\nabb\n"],
  ["shopt -s extglob; compgen -W 'aaa aab abb' -X 'a@(aa|bb)'", "aab\n"],
  ["compgen -W 'a ab abc' -X '!&' a", "a\n"],
  ["compgen -W 'first'; compgen -W ignored -W 'last last' extra ignored", "first\n"],
  ["cg_one=x; compgen -o bashdefault '${cg_'", "${cg_one}\n"],
  ["compgen -o bashdefault echo", ""],
  ["declare cg_unset; declare -a cg_array; cg_empty=(); export cg_export; compgen -v cg_; compgen -A arrayvar cg_", "cg_empty\ncg_empty\n"],
  ["enable -n compgen; type -t compgen", ""],
] as const) {
  test(`compgen recorded Bash expansion: ${source}`, async t => {
    const result = await shell(t).exec(source);
    assert.equal(result.stdout, expected);
    if (!source.startsWith("enable")) assert.equal(result.stderr, "");
  });
}

test("compgen reads virtual files and applies directory fallbacks after affixes and filters", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/adir", { recursive: true });
  await writeFuseFile(fs, "/work/afile", new Uint8Array());
  await writeFuseFile(fs, "/work/.hidden", new Uint8Array());
  await symlinkFusePath(fs, "adir", "/work/alink");
  const instance = new Shell({ fs, cwd: "/work", env: { HOME: "/work", LC_ALL: "C" } });
  t.after(() => instance.dispose());
  assert.deepEqual(new Set((await instance.exec("compgen -f")).stdout.trim().split("\n")), new Set(["adir", "afile", ".hidden", "alink"]));
  assert.deepEqual(new Set((await instance.exec("compgen -d a")).stdout.trim().split("\n")), new Set(["adir", "alink"]));
  assert.equal((await instance.exec("compgen -G 'a*' ignored")).stdout, "adir\nafile\nalink\n");
  assert.equal((await instance.exec("compgen -W 'afile' -X '*' -P pre -S end -o plusdirs a")).stdout, "adir\nalink\n");
  assert.equal((await instance.exec("compgen -f '~/af'")).stdout, "~/afile\n");
  assert.equal((await instance.exec("set -f; shopt -s failglob; compgen -G 'absent*'")).exitCode, 1);
  assert.equal((await instance.exec("GLOBIGNORE=afile; compgen -G 'a*'")).stdout, "adir\nafile\nalink\n");
  for (const command of basicCommands()) instance.register(command);
  assert.equal((await instance.exec("compgen -W '$(printf \"%s\\n\" a*)'")).stdout, "adir\nafile\nalink\n");
  await symlinkFusePath(fs, "missing", "/work/dangling");
  assert.equal((await instance.exec("compgen -G dangling")).stdout, "dangling\n");
});

test("compgen command candidates track registry changes, PATH executability, aliases and functions", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/commands");
  await writeFuseFile(fs, "/commands/cg_exec", new TextEncoder().encode(":"), { mode: 0o755 });
  await writeFuseFile(fs, "/commands/cg_data", new Uint8Array(), { mode: 0o644 });
  const instance = new Shell({ fs, env: { PATH: "/commands:/commands" } });
  t.after(() => instance.dispose());
  instance.register({ name: "cg_plugin", execute: async () => ({ exitCode: 0 }) });
  let result = await instance.exec("alias cg_alias=:; cg_function(){ :; }; compgen -c cg_");
  assert.equal(result.stdout, "cg_alias\ncg_function\ncg_plugin\ncg_exec\ncg_exec\n");
  instance.commands.unregister("cg_plugin");
  result = await instance.exec("PATH=; compgen -c cg_");
  assert.equal(result.stdout, "");
  assert.equal(result.exitCode, 1);
});

test("compgen account, group, host and service names come only from supplied database files", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc");
  for (const [name, text] of [["passwd", "virtual:x:123:123::/home/virtual:/bin/bash\n"], ["group", "virtualgroup:x:123:\n"], ["hosts", "127.0.0.1 virtualhost virtualalias # comment\n"], ["services", "virtualservice 999/tcp virtualsvc\n"]]) {
    await writeFuseFile(fs, `/etc/${name}`, new TextEncoder().encode(text));
  }
  const instance = new Shell({ fs });
  t.after(() => instance.dispose());
  assert.equal((await instance.exec("compgen -u; compgen -g; compgen -A hostname; compgen -s")).stdout, "virtual\nvirtualgroup\nvirtualhost\nvirtualalias\nvirtualservice\nvirtualsvc\n");
});

test("compgen expands directory parameters and virtual homes while leaving direct substitutions literal", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/home/virtual", { recursive: true });
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/home/virtual/alpha", new Uint8Array());
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("virtual:x:1:1::/home/virtual:/bin/bash\n"));
  const instance = new Shell({ fs, cwd: "/home/virtual", env: { HOME: "/home/virtual", OLDPWD: "/home/virtual" } });
  for (const command of basicCommands()) instance.register(command);
  t.after(() => instance.dispose());
  const result = await instance.exec("compgen -f '${HOME}/a'; compgen -f '${missing:-$HOME}/a'; compgen -f '~+/a'; compgen -f '~-/a'; compgen -f '~virtual/a'; compgen -f '$(printf /home/virtual; > /executed)/a'");
  assert.equal(result.stdout, "${HOME}/alpha\n${missing:-$HOME}/alpha\n~+/alpha\n~-/alpha\n~virtual/alpha\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 1);
  assert.equal((await instance.exec("[[ -e /executed ]]")).exitCode, 1);
  const nested = await instance.exec("compgen -f '${missing:-$(printf nested >&2; printf /home/virtual)}/a'");
  assert.equal(nested.stdout, "${missing:-$(printf nested >&2; printf /home/virtual)}/alpha\n");
  assert.equal(nested.stderr, "nested");
  assert.equal(nested.exitCode, 0);
  for (const source of ["compgen -f '\\~virtual/a'", "compgen -f '\"~virtual\"/a'", "x='~virtual'; compgen -f '$x/a'"]) {
    const literal = await instance.exec(source);
    assert.equal(literal.stdout, "");
    assert.equal(literal.stderr, "");
    assert.equal(literal.exitCode, 1);
  }
});

test("compgen callback retry, associative replies and array destinations follow Bash", async t => {
  const result = await shell(t).exec("f(){ COMPREPLY=(new); return 124; }; out=(old); compgen -V out -F f -W earlier; declare -p out; f(){ declare -gA COMPREPLY=([a]=value); }; compgen -F f; printf '%s\\n' \"${COMPREPLY-unset}\"; declare -i number; declare -n dest=number; compgen -V dest -W '3 4'; declare -p number");
  assert.equal(result.stdout, 'declare -a out=()\nunset\ndeclare -ai number=([0]="3" [1]="4")\n');
  assert.equal(result.exitCode, 0);
});

test("compgen command callback exports completion context and removes it afterward", async t => {
  const result = await shell(t).exec("COMP_LINE=before; COMP_WORDS=(keep); COMP_CWORD=4; f(){ printf '%s:%s:%s:%s:%s:%s\\n' \"$COMP_LINE\" \"$COMP_POINT\" \"$COMP_KEY\" \"$COMP_TYPE\" \"${COMP_WORDS[0]}\" \"$COMP_CWORD\"; }; compgen -C f; printf '%s:%s\\n' \"${COMP_LINE-unset}\" \"${COMP_WORDS-unset}\"");
  assert.equal(result.stdout, ":0:0:0:keep:4\nunset:unset\n");
  assert.equal(result.exitCode, 0);
});

test("compgen keeps raw shell bytes in wordlists, prefixes, callbacks, filters and array output", async t => {
  const instance = shell(t);
  for (const source of [
    "compgen -W $'\\xffx \\xfey' $'\\xff'",
    "compgen -W $'\\xffx \\xfey' -X $'\\xfe*'",
    "compgen -W x -P $'\\xff'",
    "f(){ COMPREPLY=($'\\xffx'); }; compgen -F f",
    "f(){ printf '%s\\n' $'\\xffx'; }; compgen -C f",
    "compgen -V out -W $'\\xffx'; printf '%s\\n' \"${out[0]}\"",
  ]) assert.deepEqual((await instance.exec(source)).stdoutBytes, Uint8Array.of(255, 120, 10), source);
});

test("compgen validates resolved array names and removes an unbound nameref attribute", async t => {
  const instance = shell(t);
  const element = await instance.exec("arr=(old); declare -n ref='arr[2]'; compgen -V ref -W 'a b'");
  assert.equal(element.exitCode, 1);
  assert.match(element.stderr, /compgen: `arr\[2\]': not a valid identifier/u);
  const unbound = await instance.exec("declare -n ref; compgen -V ref -W 'a b'; declare -p ref");
  assert.equal(unbound.stdout, 'declare -a ref=([0]="a" [1]="b")\n');
  assert.match(unbound.stderr, /warning: ref: removing nameref attribute/u);
});

test("compgen discovers dynamic variables without reading them and follows unset", async t => {
  const result = await shell(t).exec("RANDOM=123; expected=$RANDOM; RANDOM=123; compgen -v RANDOM; printf '%s:%s\\n' \"$RANDOM\" \"$expected\"; unset RANDOM; compgen -v RANDOM; compgen -v EPOCH");
  const lines = result.stdout.trim().split("\n");
  assert.equal(lines[0], "RANDOM");
  const values = lines[1]!.split(":");
  assert.equal(values[0], values[1]);
  assert.deepEqual(lines.slice(2), ["EPOCHREALTIME", "EPOCHSECONDS"]);
  assert.equal(result.stderr, "");
});

test("compgen reads optional extension builtins, options and live jobs", async t => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const instance = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [jobsExtension(), {
    name: "completion-fixture",
    create: () => ({ builtins: [{ name: "cg_extension", execute: async () => 0 }], options: [{ name: "cg_option", enabled: false }], shoptOptions: [{ name: "cg_shopt", enabled: false }] }),
  }] });
  instance.register({ name: "cg_wait", execute: async () => { await pending; return { exitCode: 0 }; } });
  instance.register({ name: "cg_release", execute: async () => { release(); return { exitCode: 0 }; } });
  t.after(async () => { release(); await instance.dispose(); });
  const result = await instance.exec("compgen -A builtin cg_; compgen -A setopt cg_; compgen -A shopt cg_; enable -n cg_extension; compgen -A disabled cg_; cg_wait argument & compgen -j cg_; compgen -A running cg_; cg_release; wait; compgen -A stopped");
  assert.equal(result.stdout, "cg_extension\ncg_option\ncg_shopt\ncg_extension\ncg_wait\ncg_wait\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 1);
});

test("compgen obeys expansion, output, filesystem, memory and cancellation limits", async t => {
  const instance = shell(t);
  for (const [source, limits, limit] of [
    ["compgen -W '{1..30}'", { maxExpansionFields: 20 }, "maxExpansionFields"],
    ["compgen -W 'abcdef'", { maxOutputBytes: 3 }, "maxOutputBytes"],
    ["compgen -f /", { maxFileSystemOperations: 0 }, "maxFileSystemOperations"],
    ["compgen -W 'abcdef'", { maxMemoryBytes: 1 }, "maxMemoryBytes"],
  ] as const) {
    await assert.rejects(instance.exec(source, { limits }), error => error instanceof ShellLimitError && error.limit === limit);
  }
  const controller = new AbortController();
  controller.abort(new Error("completion cancelled"));
  await assert.rejects(instance.exec("compgen -c", { signal: controller.signal }), /completion cancelled/u);
});
