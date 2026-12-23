import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
// Recorded @matbee/libreoffice-converter 2.7.2 WASM output for both txt and txt:Text.
const source = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\froman Times New Roman;}}\f0\fs24 Alpha\par}`;
const expected = encode("\uFEFFAlpha\n");

async function convert(source: string, filter: string, route: "command" | "file" | "async" | "sync") {
  const input = encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", filter, "--outdir", "/output", "/input.RTF"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.RTF", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.RTF"), original);
    return files.get("/output/input.txt")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.RTF", input);
    const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } };
    const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.RTF"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.RTF", "output"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally { await fs.destroy(); }
}

for (const route of ["command", "sync"] as const) {
  for (const filter of ["txt", "txt:Text"]) {
    it(`matches the recorded RTF TXT signature (${route}, ${filter})`, async () => {
      assert.deepEqual(await convert(source, filter, route), expected);
    });
    it(`does not double an existing RTF TXT signature (${route}, ${filter})`, async () => {
      assert.deepEqual(await convert(String.raw`{\rtf1\uc1\u-257?Alpha\par}`, filter, route), expected);
    });
  }
  for (const [options, expected] of [
    ["UTF8,LF", encode("\uFEFFAlpha\n")],
    ["UTF8,CRLF", encode("\uFEFFAlpha\r\n")],
    ["MS_1252,LF", encode("Alpha\n")],
    ["UNICODE,CRLF", new Uint8Array(Buffer.from("\uFEFFAlpha\r\n", "utf16le"))]
  ] as const) it(`preserves explicit RTF encoded-text options (${route}, ${options})`, async () => {
    assert.deepEqual(await convert(source, `txt:Text (encoded):${options}`, route), expected);
  });
  for (const paragraphs of [String.raw`Alpha\par Beta\par`, String.raw`Alpha\par\par`, String.raw`\par Alpha\par`]) {
    it(`uses the same paragraph bytes for implicit and explicit Text (${route}, ${paragraphs})`, async () => {
      const input = `{\\rtf1 ${paragraphs}}`;
      const explicit = await convert(input, "txt:Text", route);
      assert.deepEqual(explicit.subarray(0, 3), Uint8Array.of(0xef, 0xbb, 0xbf));
      assert.deepEqual(await convert(input, "txt", route), explicit);
    });
  }
}

for (const route of ["file", "async"] as const) it(`exports the default RTF TXT signature through ${route}`, async () => {
  assert.deepEqual(await convert(source, "txt", route), expected);
});
