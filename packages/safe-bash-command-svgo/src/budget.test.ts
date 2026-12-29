import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { expect, test, vi } from "vitest";
import { createSvgoCommand } from "./index.js";

async function fixture(output = "out.svg", size = 32) {
  const fs = createMemoryFuseFileSystem();
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="red"/></svg>`;
  await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/out.svg", new TextEncoder().encode("original"));
  const stdout = vi.fn(), stderr = vi.fn();
  const context: CommandContext = {
    command: "svgo", args: createCommandArguments(["in.svg", "--multipass", "-o", output]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { write: stdout }, stderr: { write: stderr }
  };
  return { fs, source, stdout, stderr, context };
}

test.each([32, 64])("checks the owner before reading %i-pixel SVG input", async size => {
  const { fs, context, stdout, stderr } = await fixture("out.svg", size);
  const read = vi.spyOn(fs, "read");
  const reason = new Error("owner refused");
  const checkBudget = vi.fn(() => { throw reason; });
  await expect(createSvgoCommand().execute({ ...context, checkBudget })).rejects.toBe(reason);
  expect(checkBudget).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out.svg"))).toBe("original");
});

test.each([new RangeError("owner range"), new SyntaxError("owner syntax"), undefined])(
  "preserves owner refusal identity instead of diagnosing it: %s", async reason => {
    const { context, fs, stdout, stderr } = await fixture();
    await expect(createSvgoCommand().execute({ ...context, checkBudget() { throw reason; } })).rejects.toBe(reason);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.svg"))).toBe("original");
  }
);


test.each(["out.svg", "in.svg", "-"])("honors a later refusal without publishing to %s", async output => {
  // Compare the same work checkpoints without timing-dependent guest yields.
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    const accepted = await fixture(output);
    let total = 0;
    expect(await createSvgoCommand().execute({ ...accepted.context, checkBudget() { total++; } })).toEqual({ exitCode: 0 });
    expect(total).toBeGreaterThan(10);
    expect(accepted.stderr).not.toHaveBeenCalled();
    const optimized = output === "-"
      ? accepted.stdout.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")
      : new TextDecoder().decode(await readFuseFile(accepted.fs, "/" + output));
    expect(optimized).toContain('<path fill="red"');

    const stopped = await fixture(output);
    const reason = new RangeError("refused before publication");
    let checks = 0;
    await expect(createSvgoCommand().execute({ ...stopped.context, checkBudget() {
      if (++checks === total) throw reason;
    } })).rejects.toBe(reason);
    expect(checks).toBe(total);
    expect(stopped.stdout).not.toHaveBeenCalled();
    expect(stopped.stderr).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await readFuseFile(stopped.fs, "/out.svg"))).toBe("original");
    expect(new TextDecoder().decode(await readFuseFile(stopped.fs, "/in.svg"))).toBe(stopped.source);
  } finally { now.mockRestore(); }
});

test("consults the owner during a nonterminating optimization plugin", async () => {
  const { fs, context, stdout, stderr } = await fixture();
  await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(
    'export default { plugins: [{name: "loop", fn() { while (true) {} }}] };'
  ));
  const reason = new Error("owner stopped optimization");
  let checks = 0;
  await expect(createSvgoCommand().execute({ ...context, checkBudget() {
    if (++checks === 500) throw reason;
  } })).rejects.toBe(reason);
  expect(checks).toBe(500);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out.svg"))).toBe("original");
});

test.each([{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxEntries: 0 }])(
  "keeps local limits with an accepting owner: %j", async limits => {
    const { fs, source, context, stdout, stderr } = await fixture();
    const checkBudget = vi.fn();
    const args = "maxEntries" in limits ? context.args : createCommandArguments(["-s", source, "-o", "out.svg"]).args;
    const command = createSvgoCommand({ limits });
    expect(await command.execute({ ...context, args, checkBudget })).toEqual({ exitCode: 1 });
    expect(checkBudget).toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.svg"))).toBe("original");
    expect(stderr).toHaveBeenCalled();
  }
);


test("cancels between configured batch files and starts the next invocation fresh", async () => {
  const { fs, context } = await fixture();
  await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(
    'let serial = 0; export default {plugins: [{name: "number", fn(root) {root.children[0].attributes["data-index"] = String(++serial);}}]};'
  ));
  const controller = new AbortController(), reason = new Error("stop after first file");
  let stdout = "";
  const command = createSvgoCommand();
  const args = createCommandArguments(["-q", "in.svg", "in.svg", "-o", "-", "-"]).args;
  await expect(command.execute({ ...context, args, signal: controller.signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); controller.abort(reason); } }
  })).rejects.toBe(reason);
  expect(stdout).toContain('data-index="1"');
  expect(stdout).not.toContain('data-index="2"');
  stdout = "";
  expect(await command.execute({ ...context, args: createCommandArguments(["-q", "in.svg", "-o", "-"]).args,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }
  })).toEqual({exitCode: 0});
  expect(stdout).toContain('data-index="1"');
});
