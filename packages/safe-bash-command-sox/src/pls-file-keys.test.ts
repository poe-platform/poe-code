import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { playlistFiles } from "./playlist.js";
import reference from "./fixtures/pls-file-keys.json" with { type: "json" };

it.each(reference.cases)("matches recorded PLS index conversion: $name", async (test) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, hex] of Object.entries({ ...reference.files, "/list.pls": test.playlist }))
    await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  const context = {
    args: ["--i", ...test.args], cwd: "/", env: { LC_ALL: "C" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: test.exitCode });
  expect({ stdout, stderr }).toEqual({ stdout: test.stdout, stderr: test.stderr });
  expect(Buffer.from(await readFuseFile(fs, "/list.pls")).toString("hex")).toBe(test.playlist);
});

// SoX 14.4.2 src/formats.c uses sscanf("%*u=%c"): C whitespace, an optional
// sign and decimal digits, then an immediate equals and a nonempty value.
it.each(["1", "001", " 1", "\t1", "\v1", "\f1", "+1", "-1", " \t+001"])(
  "accepts the native unsigned conversion syntax: %j", (index) => {
    expect([...playlistFiles(`File${index}= ../a.wav ; comment\n`, "lists/list.pls", "pls")])
      .toEqual(["lists/ ../a.wav"]);
  }
);

it.each(["", " ", "+", "-", "1 ", "1\t", "+ 1", "1x", "1.0", "0x1", "\u00a01"])(
  "skips invalid PLS indices: %j", (index) => {
    expect([...playlistFiles(`File${index}=a.wav\nFile2=c.wav\n`, "list.pls", "pls")])
      .toEqual(["c.wav"]);
  }
);

it("scans long indices without converting their numeric value", () => {
  expect([...playlistFiles(`File+${"0".repeat(65500)}1=a.wav\nFile2=\n`, "list.pls", "pls")])
    .toEqual(["a.wav"]);
});
