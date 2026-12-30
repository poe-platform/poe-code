import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand, evalSyncLess } from "./index.js";

// Recorded more(1) squeeze semantics; retained lines keep their original bytes
// under the noninteractive pager contract (no terminal newline conversion).
const cases = [
  { label: "CRLF", input: "head\r\n\r\n\r\ntail\r\n", output: "head\r\n\r\ntail\r\n" },
  { label: "mixed, CRLF first", input: "head\n\r\n\n\r\ntail\n", output: "head\n\r\ntail\n" },
  { label: "mixed, LF first", input: "head\r\n\n\r\n\ntail\r\n", output: "head\r\n\ntail\r\n" },
  { label: "LF", input: "head\n\n\ntail\n", output: "head\n\ntail\n" },
  { label: "spaces", input: "head\r\n \r\n \r\ntail\r\n", output: "head\r\n \r\n \r\ntail\r\n" },
  { label: "tabs", input: "head\r\n\t\r\n\t\r\ntail\r\n", output: "head\r\n\t\r\n\t\r\ntail\r\n" },
  { label: "bare CR", input: "head\n\r\r\n\r\r\n\n\r", output: "head\n\r\r\n\r\r\n\n\r" },
  { label: "leading and trailing", input: "\r\n\nhead\r\n\r\n\n", output: "\r\nhead\r\n\r\n" },
];

for (const name of ["more", "less"] as const) {
  for (const option of ["-s", name === "more" ? "--squeeze" : "--squeeze-blank-lines"]) {
    for (const file of [false, true]) {
      for (const { label, input, output } of cases) {
        test(`${name} ${option} squeezes ${label} from ${file ? "file" : "stdin"}`, async t => {
          const fs = createMemoryFuseFileSystem();
          t.after(() => fs.destroy());
          const bytes = new TextEncoder().encode(input);
          await writeFuseFile(fs, "/input", bytes);
          const args = [option, ...(file ? ["/input"] : [])];
          const chunks: Uint8Array[] = [];
          let stderr = "";
          const result = await createPagerCommand(name).execute({
            command: name, args, cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            // Split CRLF across chunks as well as across output lines.
            stdin: (async function* () { for (const byte of bytes) yield Uint8Array.of(byte); })(),
            stdout: { async write(chunk) { await Promise.resolve(); chunks.push(chunk.slice()); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
          });
          const banner = name === "more" && file ? "::::::::::::::\n/input\n::::::::::::::\n" : "";
          assert.deepEqual({ ...result, stdout: Buffer.concat(chunks).toString(), stderr }, {
            exitCode: 0, stdout: banner + output, stderr: "",
          });
          assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
          if (name === "less") assert.equal(evalSyncLess(bytes, args, () => bytes), output);
        });
      }
    }
  }

  for (const numbered of [false, true]) {
    test(`${name} resets CRLF blank runs and numbering per file (numbered: ${numbered})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const inputs = new Map([
        ["/first", new TextEncoder().encode("head\r\n\r\n\n")],
        ["/second", new TextEncoder().encode("\n\r\ntail\r\n")],
      ]);
      for (const [file, bytes] of inputs) await writeFuseFile(fs, file, bytes);
      const args = ["-s", ...(numbered ? ["-N"] : []), ...inputs.keys()];
      let stdout = "", stderr = "";
      const result = await createPagerCommand(name).execute({
        command: name, args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const first = numbered ? "     1  head\r\n     2  \r\n" : "head\r\n\r\n";
      const second = numbered ? "     1  \n     3  tail\r\n" : "\ntail\r\n";
      const banner = (file: string) => name === "more" ? `::::::::::::::\n${file}\n::::::::::::::\n` : "";
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 0, stdout: banner("/first") + first + banner("/second") + second, stderr: "",
      });
      if (name === "less") assert.equal(evalSyncLess(undefined, args, file => inputs.get(file)), first + second);
    });
  }
}
