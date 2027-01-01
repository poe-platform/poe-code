import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2/5.3 behavior: these keys remain distinct in both locales.
for (const locale of ["C", "C.UTF-8"]) {
  for (const option of ["-v ", "-v"]) {
    for (const destination of ["record", "ref"]) {
      for (const [name, keys, deferred] of [
        ["single raw key", [String.raw`\xff`], false],
        ["raw keys and replacement collision", [String.raw`\xff`, String.raw`\xfe`, String.raw`\xc3`, String.raw`\xe2\x82`, "�"], false],
        ["valid text", ["ascii", "é", "�"], false],
        ["deferred raw key", [String.raw`\xff`, "�"], true],
      ] as const) {
        test(`printf ${option.trim()} byte destination (${option.endsWith(" ") ? "separate" : "attached"}): ${locale}, ${destination}, ${name}`, async t => {
          const fs = createMemoryFuseFileSystem();
          const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: locale }, extensions: [arraysExtension()] });
          shell.register(createPrintfCommand());
          t.after(async () => { await shell.dispose(); await fs.destroy(); });
          const target = `${deferred ? "'" : '"'}${destination}[$key]${deferred ? "'" : '"'}`;
          const source = [
            `declare -A record=(${keys.map((key, i) => `[$'${key}']=seed${i}`).join(" ")}); declare -n ref=record`,
            // Leave the replacement-character cell untouched to detect collisions.
            ...keys.filter(key => key !== "�").map((key, i) => `key=$'${key}'; printf ${option}${target} %s value${i}; printf '%s;' "$?"`),
            'printf "N=%s:" "${#record[@]}"',
            ...keys.map(key => `key=$'${key}'; printf '<%s>' "\${record[$key]}"`),
          ].join("; ");
          const expected = "0;".repeat(keys.filter(key => key !== "�").length) + `N=${keys.length}:`
            + keys.map((key, i) => `<${key === "�" ? "seed" : "value"}${i}>`).join("");
          const result = await shell.exec(source, { signal: AbortSignal.timeout(3000) });
          assert.equal(result.exitCode, 0);
          assert.deepEqual(result.stderrBytes, new Uint8Array());
          assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected));
        });
      }
    }
  }
}

test("printf destination cache distinguishes byte source from Unicode source", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", extensions: [arraysExtension()] });
  shell.register(createPrintfCommand());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const source = String.raw`declare -A record; i=0; for key in ÿ $'\xff' ÿ $'\xff'; do printf -v "record[$key]" %s "$((i+=1))"; done; key=$'\xff'; `
    + 'printf "%s:<%s><%s>" "${#record[@]}" "${record[ÿ]}" "${record[$key]}"';
  const result = await shell.exec(source, { signal: AbortSignal.timeout(3000) });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stderrBytes, new Uint8Array());
  assert.deepEqual(result.stdoutBytes, new TextEncoder().encode("2:<3><4>"));
});

for (const route of ["single", "live", "json", "explicit"]) {
  test(`printf byte destinations preserve values, attributes and namerefs: ${route}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", extensions: [arraysExtension()] });
    shell.register(createPrintfCommand());
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); await fs.destroy(); });
    const initialize = String.raw`key=$'\xff'; declare -A record=([$key]=old); declare -Ai numbers; declare -au upper; declare -Al lower; declare -n whole=numbers element='upper[1]'`;
    const write = [
      String.raw`printf -v "record[$key]" %s $'\xfe'`,
      String.raw`printf -v "whole[$key]" %s '2+3'`,
      "printf -v element %s MiXeD",
      String.raw`printf -v "lower[$key]" %s MiXeD`,
      'printf "%s|%s|%s|%s" "${record[$key]}" "${numbers[$key]}" "${upper[1]}" "${lower[$key]}"',
    ].join("; ");
    const options = { signal: AbortSignal.timeout(3000) };
    if (route !== "single") {
      const initialized = await session.exec(initialize, options);
      assert.equal(initialized.exitCode, 0);
      assert.deepEqual(initialized.stderrBytes, new Uint8Array());
    }
    const result = route === "single" ? await shell.exec(`${initialize}; ${write}`, options)
      : route === "live" ? await session.exec(write, options)
      : await shell.exec(write, { ...options, state: route === "json" ? JSON.parse(JSON.stringify(session.state)) : session.state! });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.stderrBytes, new Uint8Array());
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(254, ...new TextEncoder().encode("|5|MIXED|mixed")));
  });
}
