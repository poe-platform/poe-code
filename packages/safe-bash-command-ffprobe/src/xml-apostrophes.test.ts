import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";
import { xmlSection } from "./probe-text.js";
import fixture from "./fixtures/xml-apostrophes.json" with { type: "json" };

const bytes = Uint8Array.from(Buffer.from(fixture.inputHex, "hex"));

it.each(fixture.cases)("preserves literal apostrophes in $writer metadata", async ({ writer, stdoutHex }) => {
  const args = ["-v", "error", "-show_entries", "format_tags=title", "-of", writer, "/in.wav"];
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.wav", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(Buffer.from(stdout).toString("hex")).toBe(stdoutHex);
  expect(Buffer.from(evalSyncFfprobe(undefined, args, () => bytes)!).toString("hex")).toBe(stdoutHex);
});

it("escapes XML delimiters while retaining apostrophes in immediate attributes", () => {
  expect([...xmlSection({ key: "title", value: `<&"'😀>` }, "tag", 0)].join(""))
    .toBe('<tag key="title" value="&lt;&amp;&quot;\'😀&gt;"/>\n');
});
