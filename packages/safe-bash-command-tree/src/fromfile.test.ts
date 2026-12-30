import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

// Recorded tree 2.2.1 outputs; listed names are data, including `.` and `..`.
test("path lists retain top-level dot names and filter nested hidden names", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  fs.lookup = async () => { throw new Error("listed paths must not be looked up"); };
  for (const [input, flags, expected] of [
    ["./a\n", [], ".\n`-- .\n    `-- a\n\n2 directories, 1 file\n"],
    ["../b\n", [], ".\n`-- ..\n    `-- b\n\n2 directories, 1 file\n"],
    ["./a\n../b\n/a/c\n", [], ".\n|-- .\n|   `-- a\n|-- ..\n|   `-- b\n`-- a\n    `-- c\n\n4 directories, 3 files\n"],
    [".a/b\n", [], ".\n`-- .a\n    `-- b\n\n2 directories, 1 file\n"],
    [".hidden\na/.b\na/visible\n", [], ".\n|-- .hidden\n`-- a\n    `-- visible\n\n2 directories, 2 files\n"],
    [".hidden\na/.b\na/visible\n", ["-a"], ".\n|-- .hidden\n`-- a\n    |-- .b\n    `-- visible\n\n2 directories, 3 files\n"],
    [".a/b\nvisible\n", ["-I", ".a"], ".\n`-- visible\n\n1 directory, 1 file\n"],
    [".a/.b\nvisible\n", ["--prune"], ".\n`-- visible\n\n1 directory, 1 file\n"],
  ] as const) await t.test(`${JSON.stringify(input)} ${flags.join(" ")}`, async () => {
    let stdout = "", stderr = "";
    const result = await createTreeCommand().execute({
      command: "tree", args: ["--fromfile", ...flags, "."], cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" },
      fs, stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  });
});

test("path-list records preserve leading U+FEFF as filename data", async t => {
  // Recorded tree 2.2.1 JSON contents and counts; only stdin has a directory root type.
  for (const option of ["--fromfile", "--fromtabfile"]) {
    for (const [input, contents, directories, files] of [
      ["\ufeffa\n", [{ type: "file", name: "\ufeffa" }], 1, 1],
      ["a\n\ufeffb\n", [{ type: "file", name: "a" }, { type: "file", name: "\ufeffb" }], 1, 2],
      ["a\n\ufeffa\n", [{ type: "file", name: "a" }, { type: "file", name: "\ufeffa" }], 1, 2],
      [option === "--fromfile" ? "a/\ufeffb\n" : "a\n\t\ufeffb\n",
        [{ type: "directory", name: "a", contents: [{ type: "file", name: "\ufeffb" }] }], 2, 1],
      [option === "--fromfile" ? "café/é\n" : "café\n\té\n",
        [{ type: "directory", name: "café", contents: [{ type: "file", name: "é" }] }], 2, 1],
    ] as const) {
      for (const source of ["stdin-byte", "stdin-chunk", "file"]) {
        await t.test(`${option} ${source} ${JSON.stringify(input)}`, async t => {
          const fs = createMemoryFuseFileSystem();
          t.after(() => fs.destroy());
          const bytes = new TextEncoder().encode(input);
          if (source === "file") await writeFuseFile(fs, "/list", bytes);
          const lookup = fs.lookup.bind(fs);
          fs.lookup = async (parent, name, options) => {
            assert.ok(source === "file" && Buffer.from(name).equals(Buffer.from("list")), "listed paths must not be looked up");
            return lookup(parent, name, options);
          };
          let stdout = "", stderr = "";
          const result = await createTreeCommand().execute({
            command: "tree", args: [option, "-Ji", ...(source === "file" ? ["list"] : [])],
            cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs, signal: new AbortController().signal,
            stdin: (async function* () {
              if (source === "file") return;
              const size = source === "stdin-byte" ? 1 : 64;
              for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
            })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0);
          assert.equal(stderr, "");
          assert.deepEqual(JSON.parse(stdout), [
            { type: source === "file" ? "file" : "directory", name: source === "file" ? "list" : ".", contents },
            { type: "report", directories, files },
          ]);
        });
      }
    }
  }
});

test("path-list records strip trailing CR and preserve interior CR", async t => {
  // Recorded tree 2.2.1 JSON contents and counts; only stdin has a directory root type.
  for (const option of ["--fromfile", "--fromtabfile"]) {
    for (const [input, contents, directories, files] of [
      [option === "--fromfile" ? "a/b\r\na/c\r\n" : "a\r\n\tb\r\n\tc\r\n",
        [{ type: "directory", name: "a", contents: [{ type: "file", name: "b" }, { type: "file", name: "c" }] }], 2, 2],
      [option === "--fromfile" ? "a/b\n" : "a\n\tb\n",
        [{ type: "directory", name: "a", contents: [{ type: "file", name: "b" }] }], 2, 1],
      [option === "--fromfile" ? "a/b\r" : "a\r\n\tb\r",
        [{ type: "directory", name: "a", contents: [{ type: "file", name: "b" }] }], 2, 1],
      [option === "--fromfile" ? "a/b\rc\n" : "a\n\tb\rc\n",
        [{ type: "directory", name: "a", contents: [{ type: "file", name: "b\rc" }] }], 2, 1],
      ["link -> target\r\n", [{ type: "link", name: "link", target: "target" }], 1, 1],
      ["link -> target\r", [{ type: "link", name: "link", target: "target" }], 1, 1],
      ["link -> tar\rget\n", [{ type: "link", name: "link", target: "tar\rget" }], 1, 1],
    ] as const) {
      for (const source of ["stdin-byte", "stdin-chunk", "file"]) {
        await t.test(`${option} ${source} ${JSON.stringify(input)}`, async t => {
          const fs = createMemoryFuseFileSystem();
          t.after(() => fs.destroy());
          const bytes = new TextEncoder().encode(input);
          if (source === "file") await writeFuseFile(fs, "/list", bytes);
          const lookup = fs.lookup.bind(fs);
          fs.lookup = async (parent, name, options) => {
            assert.ok(source === "file" && Buffer.from(name).equals(Buffer.from("list")), "listed paths must not be looked up");
            return lookup(parent, name, options);
          };
          let stdout = "", stderr = "";
          const result = await createTreeCommand().execute({
            command: "tree", args: [option, "-Ji", "--fflinks", ...(source === "file" ? ["list"] : [])],
            cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs, signal: new AbortController().signal,
            stdin: (async function* () {
              if (source === "file") return;
              const size = source === "stdin-byte" ? 1 : 64;
              for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
            })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0);
          assert.equal(stderr, "");
          assert.deepEqual(JSON.parse(stdout), [
            { type: source === "file" ? "file" : "directory", name: source === "file" ? "list" : ".", contents },
            { type: "report", directories, files },
          ]);
        });
      }
    }
  }
});

test("path-list records still reject invalid UTF-8", async t => {
  for (const option of ["--fromfile", "--fromtabfile"]) {
    for (const source of ["stdin", "file"]) await t.test(`${option} ${source}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const bytes = Uint8Array.of(0xef, 0xbb, 0xbf, 0xff, 0x0a);
      if (source === "file") await writeFuseFile(fs, "/list", bytes);
      let stdout = "";
      const result = await createTreeCommand().execute({
        command: "tree", args: [option, ...(source === "file" ? ["list"] : [])], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () { if (source === "stdin") for (const byte of bytes) yield Uint8Array.of(byte); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} },
      });
      assert.equal(result.exitCode, 1);
      assert.match(stdout, /\[internal error\]\n\n0 directories, 0 files\n$/);
    });
  }
});
