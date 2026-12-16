import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNeatoCommand } from "./index.js";

test("the pinned engine exports JSON variants, vector output, maps and existing layout formats", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "",
    stderr = "";
  const source = 'digraph G { a [URL="/a"]; a -> b }';
  const formats = ["json0", "dot_json", "xdot_json", "ps", "cmapx", "xdot", "plain-ext"];
  const context = {
    command: "neato",
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    args: createCommandArguments(formats.flatMap((format) => [`-T${format}`, "-o", `/${format}`]))
      .args,
    stdin: toByteSource(source),
    stdout: {
      async write(bytes: Uint8Array) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes: Uint8Array) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  };
  expect(await createNeatoCommand().execute(context)).toMatchObject({ exitCode: 0 });
  expect({ stdout, stderr }).toEqual({ stdout: "", stderr: "" });
  const outputs = await Promise.all(
    formats.map(async (format) => new TextDecoder().decode(await readFuseFile(fs, `/${format}`)))
  );
  expect(JSON.parse(outputs[0]!).objects[0]).toHaveProperty("pos");
  for (const inputOnly of outputs.slice(1, 3))
    expect(JSON.parse(inputOnly).objects[0]).not.toHaveProperty("pos");
  expect(outputs[3]).toContain("%!PS-Adobe-3.0");
  expect(outputs[4]).toContain('href="/a"');
  expect(outputs[5]).toContain('"xdotversion"="1.7"');
  expect(outputs[6]).toContain('edge "a" "b"');

  await writeFuseFile(fs, "/json0", new TextEncoder().encode("keep"));
  expect(
    await createNeatoCommand({ limits: { maxOutputBytes: 1 } }).execute({
      ...context,
      stdin: toByteSource(source)
    })
  ).toMatchObject({ exitCode: 1 });
  expect(stderr).toContain("output byte limit");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/json0"))).toBe("keep");
});
