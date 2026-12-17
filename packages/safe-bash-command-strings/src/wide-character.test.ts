import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createStringsCommand, type StringsLimits } from "./index.js";

async function run(bytes: Uint8Array, args: string[], chunkSize = bytes.length,
  limits: Partial<StringsLimits> = {}) {
  let stdout = "", stderr = "";
  const values = createCommandArguments(args);
  const result = await createStringsCommand({ limits }).execute({
    command: "strings", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
    })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const [encoding, width, little] of [["l", 2, true], ["b", 2, false], ["L", 4, true], ["B", 4, false]] as const) {
  function encode(text: string) {
    const bytes = new Uint8Array(text.length * width);
    for (let index = 0; index < text.length; index++) bytes[index * width + (little ? 0 : width - 1)] = text.charCodeAt(index);
    return bytes;
  }

  // GNU binutils 2.44 print_strings/unget_part_char: retry one byte after a
  // non-graphic unit, including when the preceding run is shorter than -n.
  test(`strings -e ${encoding} finds aligned and unaligned strings across chunks`, async () => {
    for (let prefix = 0; prefix < width; prefix++) {
      const bytes = Uint8Array.from([...new Uint8Array(prefix).fill(255), ...encode("hello")]);
      for (const chunkSize of [1, width + 1, bytes.length]) {
        assert.deepEqual(await run(bytes, ["-e", encoding, "-t", "d"], chunkSize), {
          exitCode: 0, stdout: `${String(prefix).padStart(7)} hello\n`, stderr: "",
        }, `prefix=${prefix}, chunkSize=${chunkSize}`);
      }
    }
  });

  test(`strings -e ${encoding} resumes after short and complete runs`, async () => {
    for (const text of ["abc", "first"]) {
      const bytes = Uint8Array.from([...encode(text), 255, ...encode("hello"), 255]);
      const first = text.length >= 4 ? "      0 first\n" : "";
      assert.deepEqual(await run(bytes, ["-e", encoding, "-t", "d"], 1), {
        exitCode: 0, stdout: `${first}${String(text.length * width + 1).padStart(7)} hello\n`, stderr: "",
      });
    }
  });

  test(`strings -e ${encoding} retains whitespace, minimum and separator options`, async () => {
    const bytes = Uint8Array.from([255, ...encode("a\nb\tc"), ...new Uint8Array(width - 1)]);
    assert.deepEqual(await run(bytes, ["-e", encoding, "-w", "-n", "5", "-s", "|"], 1), {
      exitCode: 0, stdout: "a\nb\tc|", stderr: "",
    });
    assert.deepEqual(await run(bytes, ["-e", encoding, "-n", "5"], 1), {
      exitCode: 0, stdout: "", stderr: "",
    });
  });

  test(`strings -e ${encoding} retains finite scan budgets`, async () => {
    const bytes = Uint8Array.from([255, ...encode("hello")]);
    for (const [limits, label] of [
      [{ maxInputBytes: bytes.length - 1 }, "input"],
      [{ maxRecordBytes: 4 }, "record"],
      [{ maxOutputBytes: 4 }, "output"],
      [{ maxSteps: width * 3 }, "step"],
    ] as const) {
      const result = await run(bytes, ["-e", encoding], bytes.length, limits);
      assert.equal(result.exitCode, 1, label);
      assert.equal(result.stdout, label === "record" || label === "output" ? "hell" : "", label);
      assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
    }
  });
}
