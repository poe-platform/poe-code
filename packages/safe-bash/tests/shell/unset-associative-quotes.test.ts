import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { Shell } from "../../src/shell/index.js";

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

// Recorded GNU Bash 5.2 results. No native shell is used by these tests.
for (const locale of ["C", "C.UTF-8"]) {
  for (const name of ["record", "ref"]) {
    for (const option of ["", "-v"]) {
      for (const [selector, removed, invalid] of [
        ["x", "x", false],
        ["$'x'", "$x", false],
        ['$"x"', "$x", false],
        ["$'\\x78'", "$\\x78", false],
        ["'x'", "x", false],
        ['"x"', "x", false],
        ["\\x", "x", false],
        ['"$key"', "x", false],
        ["$key", "x", false],
        ["${missing:-$'x'}", "$x", false],
        ["$(printf '%s' $'x')", "x", false],
        ["x'", undefined, true],
        ['"x', undefined, true],
        ['x"', undefined, true],
        ["x\\", undefined, true],
      ] as const) {
        test(`associative unset ${option} ${name}[${selector}] in ${locale}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: locale }, extensions: [arraysExtension()] });
          shell.commands.register(createPrintfCommand());
          try {
            const keys = ["x", "$x", "\\x78", "$\\x78", "x'", '"x', 'x"', "keep"];
            const operand = `${name}[${selector}]`;
            const result = await shell.exec(
              `declare -A record; declare -n ref=record; ` +
              keys.map((key, i) => `key=${quote(key)}; record[$key]=v${i}; `).join("") +
              `key=x; unset ${option} ${quote(operand)}; printf 'rc=%s;' "$?"; ` +
              keys.map(key => `key=${quote(key)}; printf '<%s>' "\${record[$key]}"; `).join(""),
              { signal: AbortSignal.timeout(3000) });
            assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(
              `rc=${invalid && option ? 1 : 0};` + keys.map((key, i) => `<${key === removed ? "" : `v${i}`}>`).join("")));
            assert.deepEqual(result.stderrBytes, new TextEncoder().encode(invalid && option
              ? `shell: line 1: unset: \`${operand}': not a valid identifier\n` : ""));
            assert.equal(result.exitCode, 0);
          } finally {
            await shell.dispose();
            await fs.destroy();
          }
        });
      }

      for (const key of ["$'\\377'", "'é'"]) {
        for (const quotes of ["'", '"', "$'", ""]) {
          test(`associative unset ${option} ${name} with literal ${quotes} quotes around ${key}, ${locale}`, async () => {
            const fs = createMemoryFuseFileSystem();
            const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: locale }, extensions: [arraysExtension()] });
            shell.commands.register(createPrintfCommand());
            try {
              const result = await shell.exec(
                `declare -A record; declare -n ref=record; key=${key}; dollar="\\$$key"; ` +
                `record[$key]=plain; record[$dollar]=dollar; record[keep]=keep; ` +
                `selector=${quote(quotes)}"$key"${quote(quotes.at(-1) ?? "'")}; ` +
                `unset ${option} "${name}[$selector]"; printf 'rc=%s;<%s><%s><%s>' "$?" "\${record[$key]}" "\${record[$dollar]}" "\${record[keep]}"`,
                { signal: AbortSignal.timeout(3000) });
              assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(quotes === ""
                ? `rc=${option ? 1 : 0};<plain><dollar><keep>`
                : quotes === "$'" ? "rc=0;<plain><><keep>" : "rc=0;<><dollar><keep>"));
              assert.deepEqual(result.stderrBytes, quotes === "" && option ? Uint8Array.from([
                ...new TextEncoder().encode(`shell: line 1: unset: \`${name}[`),
                ...(key === "'é'" ? new TextEncoder().encode("é") : [255]),
                ...new TextEncoder().encode("']': not a valid identifier\n"),
              ]) : new Uint8Array());
              assert.equal(result.exitCode, 0);
            } finally {
              await shell.dispose();
              await fs.destroy();
            }
          });
        }
      }

      for (const key of ["$'\\377'", "'é'", '"x\'"']) {
        for (const deferred of [false, true]) {
          test(`associative unset ${option} ${name} preserves ${key}, deferred=${deferred}, ${locale}`, async () => {
            const fs = createMemoryFuseFileSystem();
            const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: locale }, extensions: [arraysExtension()] });
            shell.commands.register(createPrintfCommand());
            try {
              const invalid = key === '"x\'"' && !deferred;
              const operand = deferred ? quote(`${name}[$key]`) : `"${name}[$key]"`;
              const result = await shell.exec(
                `declare -A record; declare -n ref=record; key=${key}; other=$'\\376'; ` +
                `record[$key]=target; record[$other]=other; record[keep]=keep; ` +
                `unset ${option} ${operand}; printf 'rc=%s;<%s><%s><%s>' "$?" "\${record[$key]}" "\${record[$other]}" "\${record[keep]}"`,
                { signal: AbortSignal.timeout(3000) });
              assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(`rc=${invalid && option ? 1 : 0};<${invalid ? "target" : ""}><other><keep>`));
              assert.deepEqual(result.stderrBytes, new TextEncoder().encode(invalid && option
                ? `shell: line 1: unset: \`${name}[x']': not a valid identifier\n` : ""));
              assert.equal(result.exitCode, 0);
            } finally {
              await shell.dispose();
              await fs.destroy();
            }
          });
        }
      }
    }
  }
}
