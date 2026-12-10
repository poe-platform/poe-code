import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { basicCommands } from "../../src/commands/basic.js";
import { ArrayLedger } from "../../src/shell/arrays/ledger.js";
import { mapfileExtension } from "../../src/shell/extensions/mapfile/index.js";

for (const control of ["break", "continue"]) {
  for (const extension of [false, true]) {
    test(`${control} outside a loop reports its source location, mapfile=${extension}`, async context => {
      const { shell, commands } = setup({ extensions: extension ? [mapfileExtension()] : [] });
      for (const command of basicCommands()) commands.register(command);
      context.after(() => shell.dispose());
      const result = await shell.exec(`printf 'pre;';\n${control}; printf 'rc=%d;' "$?"`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
        0, "pre;rc=0;", `shell: line 2: ${control}: only meaningful in a \`for', \`while', or \`until' loop\n`,
      ]);
      const loop = await shell.exec(`for x in A B; do printf '%s;' "$x"; ${control} 1; printf 'tail:%s;' "$?"; done; printf 'done:%s;' "$?"`);
      assert.deepEqual([loop.exitCode, loop.stdout, loop.stderr], [0, control === "break" ? "A;done:0;" : "A;B;done:0;", ""]);
    });
  }
  for (const prefix of ["", "builtin ", "command "]) {
    test(`${prefix}${control} reports the named shell and line`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`bash -c ':\n\n${prefix}${control}; say "rc=$?"' named-shell`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
        0, "rc=0\n", `named-shell: line 3: ${control}: only meaningful in a \`for', \`while', or \`until' loop\n`,
      ]);
    });
  }
}

for (const argument of ["", " 0", " 7"]) {
  for (const errexit of [false, true]) test(`top-level return${argument} reports usage status${errexit ? " under errexit" : ""}`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`${errexit ? "set -e; " : ""}return${argument}; say "AFTER:$?"`);
      assert.equal(result.exitCode, errexit ? 2 : 0);
      assert.equal(result.stdout, errexit ? "" : "AFTER:2\n");
      assert.equal(result.stderr, "return: can only `return' from a function or sourced script\n");
    } finally { await shell.dispose(); }
  });
}

test("return remains valid in functions and sourced scripts, then rejects top-level use", async () => {
  const { shell, fs } = setup();
  try {
    await writeFuseFile(fs, "/return.sh", new TextEncoder().encode('return 7; say WRONG'));
    const result = await shell.exec('f() { return 7; say WRONG; }; f; say "FUNCTION:$?"; . /return.sh; say "SOURCE:$?"; return 0; say "AFTER:$?"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "FUNCTION:7\nSOURCE:7\nAFTER:2\n");
    assert.equal(result.stderr, "return: can only `return' from a function or sourced script\n");
  } finally { await shell.dispose(); }
});

for (const control of ["break", "continue"]) {
  test(`${control} 0 preserves the failed loop status`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`for item in a b; do say "$item"; ${control} 0; say BODY_AFTER; done`);
      assert.equal(result.stdout, "a\n");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, `shell: line 1: ${control}: 0: loop count out of range\n`);
      const outside = await shell.exec(`${control} 0; say "OUTSIDE:$?"`);
      assert.equal(outside.stdout, "OUTSIDE:0\n");
      assert.equal(outside.stderr, `shell: line 1: ${control}: only meaningful in a \`for', \`while', or \`until' loop\n`);
      assert.equal(outside.exitCode, 0);
    } finally { await shell.dispose(); }
  });
  for (const loop of [
    'for i in 1 2; do',
    'for ((i=1;i<=2;i++)); do',
    'i=1; while ((i<=2)); do',
    'i=1; until ((i>2)); do',
  ]) test(`${loop} ${control} 0 unwinds every loop with status 1`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`${loop} say "ITER:$i"; for inner in a b; do ${control} 0; say BODY_AFTER; done; say OUTER_AFTER; ((i++)); done; say "AFTER:$?"`);
      assert.equal(result.stdout, "ITER:1\nAFTER:1\n");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, `shell: line 1: ${control}: 0: loop count out of range\n`);
      const recovered = await shell.exec('for item in a b; do say "$item"; break; done; say "RECOVERED:$?"');
      assert.equal(recovered.stdout, "a\nRECOVERED:0\n");
      assert.equal(recovered.stderr, "");
    } finally { await shell.dispose(); }
  });
}

for (const [name, source, expected, status] of [
  ["three clauses", 'for ((i=0; i<3; i++)); do say "$i"; done; say "end:$i"', "0\n1\n2\nend:3\n", 0],
  ["immediate do", 'for ((i=0;i<1;i++))do say yes; done', "yes\n", 0],
  ["empty clauses", 'i=0; for ((;;)); do say "$i"; break; done', "0\n", 0],
  ["false initial condition", 'for ((i=0;0;i++)); do say WRONG; done; say "$i:$?"', "0:0\n", 0],
  ["continue performs step", 'for ((i=0;i<3;i++)); do if ((i==1)); then continue; fi; say "$i"; done', "0\n2\n", 0],
  ["break skips step", 'for ((i=0;i<3;i++)); do break; done; say "$i"', "0\n", 0],
  ["last body status", 'for ((i=0;i<2;i++)); do false; done', "", 1],
  ["errexit ignores header truth status", 'set -e; for ((i=0;i<1;i++)); do say yes; done; say end', "yes\nend\n", 0],
  ["standalone condition parity", 'i=0; while ((i<2)); do say "$i"; ((i++)); done', "0\n1\n", 0],
  ["positional arithmetic", 'set -- 2; for ((i=0;i<$1;i++)); do say "$i"; done', "0\n1\n", 0],
  ["nested continue", 'for ((i=0;i<3;i++)); do for ((j=0;j<2;j++)); do say "$i,$j"; continue 2; done; done', "0,0\n1,0\n2,0\n", 0],
  ["nested break", 'for ((i=0;i<3;i++)); do for ((j=0;j<2;j++)); do break 2; done; done; say "$i,$j"', "0,0\n", 0],
  ["newlines", 'for ((i=0;\ni<2;\ni++))\ndo\nsay "$i"\ndone', "0\n1\n", 0],
  ["condition and step side effects", 'for ((i=0;(i+=1)<3;i+=1)); do say "$i"; done; say "$i"', "1\n3\n", 0],
  ["conditional body suppresses errexit", 'set -e; if for ((i=0;i<1;i++)); do false; say body; done; then say yes; fi', "body\nyes\n", 0],
  ["body errexit remains active", 'set -e; for ((i=0;i<1;i++)); do false; done; say WRONG', "", 1],
  ["return skips step", 'f() { for ((i=0;i<2;i++)); do return 7; done; }; f; say "$i:$?"', "0:7\n", 0],
] as const) test(`arithmetic for: ${name}`, async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
    assert.equal(result.exitCode, status);
  } finally { await shell.dispose(); }
});

for (const kind of ["while", "until"]) {
  for (const externalSignal of [false, true]) {
    for (const [name, source, expected] of [
      ["direct break", `${kind} break; do say WRONG; done; say AFTER`, "AFTER\n"],
      ["compound break", `${kind} if true; then break; fi; do say WRONG; done; say AFTER`, "AFTER\n"],
      ["continue", `i=0; ${kind} ((i+=1)); if ((i<3)); then continue; fi; ((${kind === "while" ? "i<4" : "i>=4"})); do say "$i"; done; say "END:$i"`, "3\nEND:4\n"],
      ["nested break", `for ((i=0;i<3;i++)); do ${kind} if true; then break 2; fi; do say WRONG; done; say WRONG; done; say "END:$i"`, "END:0\n"],
      ["nested continue", `for ((i=0;i<3;i++)); do ${kind} if true; then continue 2; fi; do say WRONG; done; say WRONG; done; say "END:$i"`, "END:3\n"],
      ["return", `f() { ${kind} if true; then return 7; fi; do say WRONG; done; say WRONG; }; f; say "END:$?"`, "END:7\n"],
      ["break after asynchronous prefix", `${kind} say PREFIX; break; do say WRONG; done; say AFTER`, "PREFIX\nAFTER\n"],
    ] as const) test(`${kind} condition ${name}${externalSignal ? " with external signal" : ""}`, async () => {
      const { shell } = setup({ limits: { maxLoopIterations: 64 } });
      try {
        const result = await shell.exec(source, externalSignal ? { signal: new AbortController().signal } : {});
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, expected);
        assert.equal((await shell.exec("say recovered")).stdout, "recovered\n");
      } finally { await shell.dispose(); }
    });
  }
}

for (const source of ["while false; do :; done", "until true; do :; done"]) {
  for (const externalSignal of [false, true]) test(`loop redirect avoids speculative filesystem admission: ${source}${externalSignal ? " with external signal" : ""}`, async () => {
    const { shell } = setup();
    try {
      const options = {
        limits: { maxFileSystemOperations: 8 },
        ...(externalSignal ? { signal: new AbortController().signal } : {}),
      };
      const baseline = await shell.exec(`sink=/dev/null; ${source} >"$sink"`, options);
      assert.equal(baseline.exitCode, 0);
      assert.equal(baseline.stdout, "");
      assert.equal(baseline.stderr, "");
      const result = await shell.exec(`${source} >/dev/null`, options);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal((await shell.exec("say recovered")).stdout, "recovered\n");
    } finally { await shell.dispose(); }
  });
}

for (const header of ["i=1/0;1;i++", "i=0;1/0;i++", "i=0;i<1;i=1/0"]) test(`arithmetic for header error remains status 1 under errexit: ${header}`, async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec(`set -e; for ((${header})); do :; done; say "after:$?"`);
    assert.equal(result.stdout, "after:1\n");
    assert.equal(result.exitCode, 0);
    assert.match(result.stderr, /division by 0/u);
  } finally { await shell.dispose(); }
});

test("function display retains arithmetic for clauses", async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec('f() { for ((i=0;i<2;i++)); do say "$i"; done; }; type f');
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /for \(\( i=0; i<2; i\+\+ \)\)/u);
  } finally { await shell.dispose(); }
});

for (const source of ['for ((i=0;i<2)); do :; done', 'for ((i=0;i<2;i++;i++)); do :; done', 'for ((i=0;i<2;i++); do :; done']) test(`arithmetic for rejects malformed header: ${source}`, async () => {
  const { shell } = setup();
  try { assert.equal((await shell.exec(source)).exitCode, 2); }
  finally { await shell.dispose(); }
});

for (const [limits, limit] of [
  [{ maxCommands: 2 }, "maxCommands"],
  [{ maxParseUnits: 10 }, "maxParseUnits"],
  [{ maxOutputBytes: 1 }, "maxOutputBytes"],
] as const) test(`arithmetic for preserves ${limit}`, async () => {
  const { shell } = setup();
  try {
    await assert.rejects(shell.exec('for ((i=0;i<3;i++)); do say "$i"; done', { limits }),
      error => error instanceof ShellLimitError && error.limit === limit);
  } finally { await shell.dispose(); }
});

for (const reason of [false, { cancelled: "arithmetic for" }]) test(`arithmetic for cancels with exact ${typeof reason} reason`, async () => {
  const { shell } = setup();
  const controller = new AbortController();
  let bodies = 0;
  shell.register({ name: "count", execute() { bodies++; return { exitCode: 0 }; } });
  try {
    const pending = shell.exec('for ((;;)); do count; done', { signal: controller.signal });
    const rejection = assert.rejects(pending, error => error === reason);
    setTimeout(() => controller.abort(reason), 0);
    await rejection;
    const stopped = bodies;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(bodies, stopped);
    assert.equal((await shell.exec("say recovered")).stdout, "recovered\n");
  } finally { await shell.dispose(); }
});

for (const source of [
  'for ((i=0;i<1;i+=0)); do :; done',
  'for ((i=-1000000;i<1;i++)); do :; done',
  'for ((i=0;i<2;i++)); do i=0; done',
  'for ((i=0;i<2;i++)); do x=$((i=0)); done',
  "j='i=0'; for ((i=0;i<2;i++)); do x=$((j)); done",
]) test(`unproved arithmetic loop bounds still yield to cancellation: ${source}`, async () => {
  const { shell } = setup({ limits: { maxCommands: 200000, maxLoopIterations: 100000, maxCpuMs: 2000 } });
  const controller = new AbortController();
  let yielded = false;
  const pending = setImmediate(() => { yielded = true; controller.abort(false); });
  try {
    await assert.rejects(shell.exec(source, { signal: controller.signal }), error => error === false);
    assert.equal(yielded, true);
    assert.equal((await shell.exec("say recovered")).stdout, "recovered\n");
  } finally { clearImmediate(pending); await shell.dispose(); }
});

test("bounded arithmetic loops preserve copied values and final induction state", async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec('for ((i=0;i<1000;i++)); do copy=$i; done; say "$i:$copy"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "1000:999\n");
  } finally { await shell.dispose(); }
});

test("arithmetic loop substitution awaits status admission without losing captured output", async context => {
  const internalLedgers = new Set<ArrayLedger>();
  const createInternal = ArrayLedger.createInternal;
  context.mock.method(ArrayLedger, "createInternal", function(...args: Parameters<typeof createInternal>) {
    const ledger = createInternal(...args);
    internalLedgers.add(ledger);
    return ledger;
  });
  const checkpoint = ArrayLedger.prototype.checkpoint;
  let yielded = false;
  context.mock.method(ArrayLedger.prototype, "checkpoint", function(this: ArrayLedger, signal?: AbortSignal, units?: number) {
    if (internalLedgers.has(this) && units === 0 && !yielded) {
      yielded = true;
      return Promise.resolve();
    }
    return checkpoint.call(this, signal, units);
  });
  const { shell } = setup();
  shell.register(basicCommands().find(command => command.name === "echo")!);
  try {
    const result = await shell.exec('a=(1) value=$(for ((i=0;i<2;i++)); do echo x; done); say "$value"');
    assert.equal(yielded, true);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "x\nx\n");
    assert.equal(result.exitCode, 0);
  } finally { await shell.dispose(); }
});

for (const source of [
  'for ((i=0;i<2;i++)); do echo x > /file$((i=0)); done',
  "j='i=0'; for ((i=0;i<2;i++)); do echo x > /file$((j)); done",
]) test(`arithmetic loop redirect targets still yield to cancellation: ${source}`, async () => {
  // Two loop quanta bound a missing yield without racing the host clock against setImmediate.
  const { shell } = setup({ limits: { maxCommands: 8192, maxLoopIterations: 4096 } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  const controller = new AbortController();
  const pending = setImmediate(() => controller.abort(false));
  try {
    await assert.rejects(shell.exec(source, { signal: controller.signal }), error => error === false);
    assert.equal((await shell.exec("say recovered")).stdout, "recovered\n");
  } finally { clearImmediate(pending); await shell.dispose(); }
});

test("bounded arithmetic loops preserve redirects with variable values and targets", async () => {
  const { shell, fs } = setup();
  shell.register(basicCommands().find(command => command.name === "echo")!);
  try {
    const result = await shell.exec('for ((i=0;i<3;i++)); do echo value$i > /file$i; done; say "$i"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "3\n");
    for (let i = 0; i < 3; i++) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/file${i}`)), `value${i}\n`);
  } finally { await shell.dispose(); }
});

test("bounded arithmetic loops preserve literal and quoted-variable redirects", async () => {
  const { shell, fs } = setup();
  shell.register(basicCommands().find(command => command.name === "echo")!);
  try {
    const result = await shell.exec('for ((i=0;i<3;i++)); do echo literal >> /literal; echo "value$i" > "/file$i"; done; say "$i"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "3\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/literal")), "literal\nliteral\nliteral\n");
    for (let i = 0; i < 3; i++) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/file${i}`)), `value${i}\n`);
  } finally { await shell.dispose(); }
});

for (const header of ["for ((i=0;i<2;i++))", "for i in {1..2}"]) {
  for (const [word, expected] of [["val{a,b}", "vala valb\n"], ["/val*", "/value\n"], ["~", "/home\n"]]) test(`redirected loop expands ${word}: ${header}`, async () => {
    const { shell, fs } = setup({ env: { HOME: "/home" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    await writeFuseFile(fs, "/value", new Uint8Array());
    try {
      const result = await shell.exec(`${header}; do echo ${word} > /file; done`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), expected);
    } finally { await shell.dispose(); }
  });

  test(`redirected loop expands glob targets and reports ambiguous brace targets: ${header}`, async () => {
    const { shell, fs } = setup();
    shell.register(basicCommands().find(command => command.name === "echo")!);
    await writeFuseFile(fs, "/file-a", new Uint8Array());
    try {
      const result = await shell.exec(`${header}; do echo x > /file-*; done`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file-a")), "x\n");
      const ambiguous = await shell.exec(`${header}; do echo x > /file{a,b}; done`);
      assert.equal(ambiguous.exitCode, 1);
      assert.match(ambiguous.stderr, /Ambiguous redirect/);
    } finally { await shell.dispose(); }
  });

  test(`redirected loop preserves quoted brace and glob text: ${header}`, async () => {
    const { shell, fs } = setup();
    shell.register(basicCommands().find(command => command.name === "echo")!);
    try {
      const result = await shell.exec(`${header}; do echo "val{a,b}*~" > "/file{a,b}*"; done`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file{a,b}*")), "val{a,b}*~\n");
    } finally { await shell.dispose(); }
  });
}

for (const [source, path, expected] of [
  ['IFS=:; for i in {1..2}; do echo val$((i)) > /file; done', "/file", "val2\n"],
  ['IFS=:; for i in {1..2}; do echo x > /file$((i)); done', "/file2", "x\n"],
  ['for i in {1..2}; do echo "val$(echo /item*)" > /file; done', "/file", "val/item\n"],
  ['for i in {1..2}; do echo x > "/file$(echo item*)"; done', "/fileitem", "x\n"],
]) test(`redirected brace loops preserve full expansion: ${source}`, async () => {
  const { shell, fs } = setup();
  shell.register(basicCommands().find(command => command.name === "echo")!);
  await writeFuseFile(fs, "/item", new Uint8Array());
  try {
    const result = await shell.exec(source!);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path!)), expected);
  } finally { await shell.dispose(); }
});

for (const header of ["for ((i=0;i<1500;i++))", "for i in {1..1500}"]) test(`bounded loops with wide bodies still yield to cancellation: ${header}`, async () => {
  const { shell } = setup({ limits: { maxCommands: 100000, maxLoopIterations: 100000, maxCpuMs: 2000 } });
  const controller = new AbortController();
  const source = `${header}; do ${'copy=$i;'.repeat(128)} done`;
  const pending = setImmediate(() => controller.abort(false));
  try {
    await assert.rejects(shell.exec(source, { signal: controller.signal }), error => error === false);
    assert.equal((await shell.exec("say recovered")).stdout, "recovered\n");
  } finally { clearImmediate(pending); await shell.dispose(); }
});

test("arithmetic for uses the shared loop iteration cap", async () => {
  const { shell } = setup();
  try {
    await assert.rejects(shell.exec('for ((;;)); do :; done', { limits: { maxLoopIterations: 2 } }),
      error => error instanceof ShellLimitError && error.limit === "maxLoopIterations");
  } finally { await shell.dispose(); }
});
