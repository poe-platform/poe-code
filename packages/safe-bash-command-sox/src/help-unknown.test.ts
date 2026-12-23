import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { effects, formatNames } from "./parameters.js";
import reference from "./help-unknown-reference.json" with { type: "json" };

function fixture(args: string[]) {
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const accessInput = vi.fn(() => { throw new Error("Help must not access audio"); });
  const context = {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    get fs() { return accessInput(); },
    get stdin() { return accessInput(); },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { stdout, stderr, accessInput, context };
}

it.each(reference.cases)("reports an unknown name and only available capabilities ($args)", async ({ args, message, heading, exitCode, stderr: error }) => {
  const { stdout, stderr, accessInput, context } = fixture(args);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode });
  const output = Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString();
  expect(output.startsWith(`${message}\n${heading} `)).toBe(true);
  const names = output.slice(output.indexOf(heading) + heading.length).trim().split(" ");
  expect(names).toEqual((heading === "EFFECTS:" ? [...effects.keys()] : [...formatNames]).sort());
  expect(names).not.toContain("ladspa");
  expect(names).not.toContain("alsa");
  expect(stdout).toHaveBeenCalledOnce();
  expect(Buffer.concat(stderr.mock.calls.map(([chunk]) => chunk)).toString()).toBe(error);
  expect(stderr).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

it.each(["--help-effect", "--help-format"])("includes the supplied %s name and enforces the UTF-8 byte boundary", async option => {
  const args = [option, "不存在"];
  const first = fixture(args);
  expect(await createSoxCommand().execute(first.context)).toEqual({ exitCode: 1 });
  const output = Buffer.concat(first.stdout.mock.calls.map(([chunk]) => chunk));
  expect(output.toString()).toContain("`不存在'.\n");
  for (const maxOutputBytes of [output.length - 1, output.length]) {
    const { stdout, stderr, accessInput, context } = fixture(args);
    expect(await createSoxCommand({ limits: { maxOutputBytes } }).execute(context)).toEqual({ exitCode: 1 });
    if (maxOutputBytes < output.length) {
      expect(stdout).not.toHaveBeenCalled();
      expect(Buffer.concat(stderr.mock.calls.map(([chunk]) => chunk)).toString()).toContain("Output byte limit exceeded");
    } else {
      expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk))).toEqual(output);
      expect(stderr).not.toHaveBeenCalled();
    }
    expect(accessInput).not.toHaveBeenCalled();
  }
});

it.each(["--help-effect", "--help-format"])("preserves unknown %s names", async option => {
  for (const name of ["constructor", "__proto__", "UNKNOWN"]) {
    const { stdout, stderr, accessInput, context } = fixture([`${option}=${name}`]);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
    expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString()).toContain(`called \`${name}'.\n${option === "--help-effect" ? "EFFECTS" : "AUDIO FILE FORMATS"}: `);
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  }
});

it.each(["--help-effect", "--help-format"])("cancels blocked %s diagnostics without waiting for stdout", async option => {
  const { stdout, stderr, accessInput, context } = fixture([option, "unknown"]);
  const controller = new AbortController();
  const reason = new Error("stop unknown help");
  let release!: () => void;
  stdout.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  const fulfilled = vi.fn(), rejected = vi.fn();
  const execution = Promise.resolve(createSoxCommand().execute(Object.create(context, { signal: { value: controller.signal } }))).then(fulfilled, rejected);
  try {
    await setImmediate();
    expect(stdout).toHaveBeenCalledOnce();
    expect(fulfilled).not.toHaveBeenCalled();
    controller.abort(reason);
    await setImmediate();
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  } finally {
    release?.();
    await execution;
  }
});
