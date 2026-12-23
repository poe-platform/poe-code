import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./combine-rate-reference.json" with { type: "json" };

it.each(reference.cases.flatMap(fixture => [false, true].map(errorOnly => ({ ...fixture, errorOnly }))))(
  "preserves recorded parallel-input errors: $name (error-only: $errorOnly)", async fixture => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, hex] of Object.entries(fixture.files))
    await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: [...(fixture.errorOnly ? ["-V1"] : []), ...fixture.args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode).toBe(fixture.exitCode);
  expect(Buffer.concat(stderr).toString()).toBe(fixture.errorOnly
    ? "sox FAIL sox: Input files must have the same sample-rate\n" : fixture.stderr);
  expect(stdout).toHaveLength(0);
  await expect(resolveFusePath(fs, "/out371.raw")).rejects.toMatchObject({ code: "ENOENT" });
});
