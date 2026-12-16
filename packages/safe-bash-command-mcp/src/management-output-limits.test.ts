import { expect, it, vi } from "vitest";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createMcpCommand } from "./management.js";

function context(args: string[]) {
  const stdout = vi.fn(async (_chunk: Uint8Array) => {});
  const stderr = vi.fn(async (_chunk: Uint8Array) => {});
  const value: CommandContext = { command: "mcp", args, cwd: "/", env: {},
    fs: {} as CommandContext["fs"], signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { write: stdout }, stderr: { write: stderr } };
  return { value, stdout, stderr };
}

const diagnostic = '{"error":{"name":"Error","message":"MCP command output byte limit exceeded"}}\n';

it.each([1, Buffer.byteLength(diagnostic) - 1, Buffer.byteLength(diagnostic), 128])(
  "bounds management limit diagnostics to %i bytes", async maxOutputBytes => {
    const f = context(["--help"]);
    await expect(createMcpCommand({ maxOutputBytes }).execute(f.value)).resolves.toEqual({ exitCode: 1 });
    expect(f.stdout).not.toHaveBeenCalled();
    const output = Buffer.concat(f.stderr.mock.calls.map(([chunk]) => chunk)).toString();
    expect(output).toBe(maxOutputBytes < Buffer.byteLength(diagnostic) ? "" : diagnostic);
  }
);

it("returns failure when an argument diagnostic cannot fit", async () => {
  const f = context(["unknown"]);
  await expect(createMcpCommand({ maxOutputBytes: 1 }).execute(f.value)).resolves.toEqual({ exitCode: 1 });
  expect(f.stdout).not.toHaveBeenCalled();
  expect(f.stderr).not.toHaveBeenCalled();
});

it("preserves management output at the exact byte ceiling", async () => {
  const baseline = context(["--help"]);
  expect(await createMcpCommand().execute(baseline.value)).toEqual({ exitCode: 0 });
  const expected = Buffer.concat(baseline.stdout.mock.calls.map(([chunk]) => chunk));
  const f = context(["--help"]);
  expect(await createMcpCommand({ maxOutputBytes: expected.byteLength }).execute(f.value)).toEqual({ exitCode: 0 });
  expect(Buffer.concat(f.stdout.mock.calls.map(([chunk]) => chunk))).toEqual(expected);
  expect(f.stderr).not.toHaveBeenCalled();
});

it("preserves output sink failures and cancellation", async () => {
  const f = context(["--help"]);
  const failure = new Error("sink closed");
  f.stderr.mockRejectedValueOnce(failure);
  await expect(createMcpCommand({ maxOutputBytes: 128 }).execute(f.value)).rejects.toBe(failure);
  const cancellation = new Error("cancelled by host");
  await expect(createMcpCommand({ maxOutputBytes: 1 }).execute({ ...f.value,
    signal: AbortSignal.abort(cancellation) })).rejects.toBe(cancellation);
});
