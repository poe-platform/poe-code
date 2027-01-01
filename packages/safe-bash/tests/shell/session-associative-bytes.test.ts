import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { Shell, type ShellResult, type ShellSessionState } from "../../src/shell/index.js";

const setup = String.raw`declare -A record=([$'\xff']=one [$'\xfe']=two ['�']=replacement [$'\xc3']=partial [$'\xe2\x82']=truncated [ascii]=text ['é']=utf8 [2]=numeric [__proto__]=property); declare -n ref=record`;
const keysHex = "ff0afe0aefbfbd0ac30ae2820a61736369690ac3a90a320a5f5f70726f746f5f5f0a";

function check(result: ShellResult, expected: string): void {
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stderrBytes, new Uint8Array());
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected);
}

for (const locale of ["C", "C.UTF-8"]) {
  for (const target of ["record", "ref"]) {
    for (const restore of ["deferred", "eager"] as const) {
      test(`associative byte keys survive ${restore} session restoration through ${target} in ${locale}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs, env: { LC_ALL: locale }, extensions: [arraysExtension()] });
        shell.commands.register(createPrintfCommand());
        const session = shell.createSession();
        const options = () => ({
          signal: AbortSignal.timeout(3000),
          ...(restore === "eager" ? { limits: { maxExpansionBytes: 65536, maxExpansionFields: 1024 } } : {}),
        });
        const read = `printf '%s\\n' "\${#${target}[@]}" "\${!${target}[@]}"; for k in "\${!${target}[@]}"; do printf '%s\\n' "\${${target}[$k]}"; done`;
        const append = `for k in "\${!${target}[@]}"; do ${target}[$k]+=tail; done`;
        const values = ["one", "two", "replacement", "partial", "truncated", "text", "utf8", "numeric", "property"];
        const expected = (suffix = "") => "390a" + keysHex + Buffer.from(values.map(value => value + suffix + "\n").join("")).toString("hex");
        try {
          check(await shell.exec(`${setup}; ${read}`, options()), expected());
          check(await shell.exec(`${setup}; ${append}; ${read}`, options()), expected("tail"));
          check(await session.exec(setup, options()), "");
          const saved = session.state!;
          const serialized = JSON.stringify(saved);
          check(await session.exec(read, options()), expected());
          check(await session.exec(`${append}; ${read}`, options()), expected("tail"));
          for (const state of [saved, JSON.parse(serialized) as ShellSessionState]) {
            check(await shell.exec(read, { ...options(), state }), expected());
            check(await shell.exec(`${append}; ${read}`, { ...options(), state }), expected("tail"));
            const fork = shell.createSession(state);
            try {
              check(await fork.exec(read, options()), expected());
              check(await fork.exec(`${append}; ${read}`, options()), expected("tail"));
              check(await session.exec(read, options()), expected("tail"));
              check(await fork.exec(`${append}; ${read}`, options()), expected("tailtail"));
              check(await session.exec(read, options()), expected("tail"));
            } finally { await fork.dispose(); }
          }
          assert.equal(JSON.stringify(saved), serialized);
          check(await shell.exec(read, { ...options(), state: saved }), expected());
        } finally {
          await session.dispose();
          await shell.dispose();
          await fs.destroy();
        }
      });
    }
  }
}

test("a lone raw key keeps byte values and appends across serialized turns", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, extensions: [arraysExtension()] });
  shell.commands.register(createPrintfCommand());
  const session = shell.createSession();
  const options = () => ({ signal: AbortSignal.timeout(3000) });
  try {
    check(await session.exec(String.raw`declare -A record=([$'\xff']=$'\xfd'); k=$'\xff'`, options()), "");
    const saved = session.state!;
    const read = 'printf "%s\\n" "${#record[@]}" "${!record[@]}" "${record[$k]}"';
    check(await session.exec(read, options()), "310aff0afd0a");
    session.state = JSON.parse(JSON.stringify(saved)) as ShellSessionState;
    check(await session.exec(String.raw`record[$k]+=$'\xfe'; ` + read, options()), "310aff0afdfe0a");
    check(await session.exec(read, options()), "310aff0afdfe0a");
    check(await shell.exec(read, { ...options(), state: saved }), "310aff0afd0a");
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});

test("legacy text keys retain explicit order and are not decoded as hex", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, extensions: [arraysExtension()] });
  shell.commands.register(createPrintfCommand());
  const session = shell.createSession({
    cwd: "/",
    arrays: {
      record: { kind: "associative", elements: { ff: "hex", "2": "two", "�": "utf8" }, keyOrder: ["ff", "�", "2"] },
    },
  });
  try {
    for (let turn = 0; turn < 2; turn++) {
      check(await session.exec('printf "%s" "${record[ff]}" "${record[�]}" "${record[missing]}"'), Buffer.from("hexutf8").toString("hex"));
      check(await session.exec('printf "%s\\n" "${!record[@]}" "${record[@]}"', { signal: AbortSignal.timeout(3000) }),
        Buffer.from("ff\n�\n2\nhex\nutf8\ntwo\n").toString("hex"));
    }
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});

test("encoded keys respect a lower expansion budget on restore", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, extensions: [arraysExtension()] });
  const session = shell.createSession();
  try {
    check(await session.exec(`declare -A record=([$'${String.raw`\xff`.repeat(128)}']=value)`, { signal: AbortSignal.timeout(3000) }), "");
    const saved = session.state!;
    for (const state of [saved, JSON.parse(JSON.stringify(saved)) as ShellSessionState]) {
      await assert.rejects(shell.exec(":", {
        state: { cwd: "/", arrays: state.arrays },
        limits: { maxExpansionBytes: 64 },
        signal: AbortSignal.timeout(3000),
      }), /maxExpansionBytes/);
    }
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});
