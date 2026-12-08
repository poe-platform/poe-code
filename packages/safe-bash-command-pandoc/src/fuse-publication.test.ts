import {expect, it} from "vitest";
import {MemoryFileSystem} from "@poe-code/safe-fs/fs/memory";
import {createPandocCommand} from "./command.js";

it("publishes document output using only the retained FUSE core", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  let error = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", "csv", "-t", "html", "-o", "/result.html"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {yield new TextEncoder().encode("a\nb\n");})(), stdout: {async write() {throw new Error("unexpected stdout");}},
    stderr: {async write(bytes) {error += new TextDecoder().decode(bytes);}}});
  expect({result, error}).toEqual({result: {exitCode: 0}, error: ""});
  expect(new TextDecoder().decode(await memory.readFile("/result.html"))).toContain("<td>b</td>");
  await fs.destroy();
});
