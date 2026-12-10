import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";

vi.mock("node:fs/promises", () => fs.promises);
vi.mock("node:child_process", () => ({ spawn: vi.fn(), execFile: vi.fn() }));
import { spawn, execFile } from "node:child_process";

let child: EventEmitter & { pid: number; stdout: PassThrough };
let running: Promise<unknown>;
let kill: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("process", Object.defineProperties(Object.create(process), {
    argv: { value: [process.execPath, "test-kernel-fuse.mjs", "--test-name-pattern=lifetime"] },
    platform: { value: "linux" },
    getuid: { value: () => 1000 },
    getgid: { value: () => 1000 },
    env: { value: { ...process.env, TMPDIR: "/scratch" } },
    stdout: { value: new PassThrough() },
  }));
  vol.fromJSON({ "/proc/self/mounts": "" });
  child = Object.assign(new EventEmitter(), { pid: 12345, stdout: new PassThrough() });
  vi.mocked(spawn).mockClear().mockReturnValue(child as never);
  vi.mocked(execFile).mockClear().mockImplementation((...args: unknown[]) => {
    vol.writeFileSync("/proc/self/mounts", "");
    (args.at(-1) as (error: null, stdout: string, stderr: string) => void)(null, "", "");
    return new EventEmitter() as never;
  });
  kill = vi.spyOn(process, "kill").mockImplementation(() => {
    child.emit("exit", null);
    child.emit("close", null);
    return true;
  });
});

afterEach(async () => {
  child.emit("exit", 0);
  child.emit("close", 0);
  await running;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vol.reset();
});

async function start() {
  running = import("../scripts/test-kernel-fuse.mjs").catch(error => error);
  await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
}

it("lets completed cases renew the watchdog beyond the total suite budget", async () => {
  await start();
  for (let index = 1; index <= 4; index++) {
    await vi.advanceTimersByTimeAsync(20_000);
    child.stdout.write("ok " + index);
    child.stdout.write(" - kernel case\n");
  }
  expect(kill).not.toHaveBeenCalled();
  child.emit("exit", 0);
  child.emit("close", 0);
  expect(await running).not.toBeInstanceOf(Error);
});

it("kills a hung suite even when diagnostics keep arriving", async () => {
  await start();
  await vi.advanceTimersByTimeAsync(20_000);
  child.stdout.write("# still waiting\n");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(kill).toHaveBeenCalledWith(-child.pid, "SIGKILL");
  expect(await running).toEqual(new Error("Kernel FUSE tests made no progress for 30 seconds"));
});

it("forwards focused test selection and keeps the owned process marker", async () => {
  await start();
  const [, args, options] = vi.mocked(spawn).mock.calls[0]!;
  expect(args).toContain("--test-name-pattern=lifetime");
  expect(args).toContain("--test-reporter=tap");
  expect(options).toMatchObject({ detached: true, env: {
    SAFE_FS_KERNEL_TEST_ROOT: expect.stringContaining("/scratch/fuse-kernel-test-"),
    TMPDIR: options!.env!.SAFE_FS_KERNEL_TEST_ROOT,
  } });
});

it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("cleans owned mounts and processes on %s", async signal => {
  await start();
  const options = vi.mocked(spawn).mock.calls[0]![2]!;
  const directory = options.env!.SAFE_FS_KERNEL_TEST_ROOT!;
  vol.mkdirSync("/proc/222/fdinfo", { recursive: true });
  vol.writeFileSync("/proc/222/environ", "SAFE_FS_KERNEL_TEST_ROOT=" + directory + "\0");
  vol.writeFileSync("/proc/222/cmdline", process.execPath + "\0");
  vol.writeFileSync("/proc/222/fdinfo/7", "fuse_connection: 17\n");
  vol.mkdirSync("/sys/fs/fuse/connections/17", { recursive: true });
  vol.chownSync("/sys/fs/fuse/connections/17", process.getuid!(), process.getgid!());
  vol.mkdirSync(directory + "/mount");
  vol.writeFileSync("/proc/self/mounts", "safe-fs " + directory + "/mount fuse rw 0 0\n");
  vol.mkdirSync("/proc/333/fdinfo", { recursive: true });
  vol.writeFileSync("/proc/333/environ", "SAFE_FS_KERNEL_TEST_ROOT=/other\0");
  vol.writeFileSync("/proc/333/cmdline", process.execPath + "\0");
  kill.mockImplementation((pid: number) => {
    if (pid === 222) {
      expect(vol.readFileSync("/sys/fs/fuse/connections/17/abort", "utf8")).toBe("1\n");
      vol.rmSync("/proc/222", { recursive: true });
    }
    if (pid === -child.pid) { child.emit("exit", null); child.emit("close", null); }
    return true;
  });
  process.emit(signal);
  expect(await running).toEqual(new Error("Kernel FUSE test interrupted: " + signal));
  expect(kill).toHaveBeenCalledWith(222, "SIGKILL");
  expect(kill).not.toHaveBeenCalledWith(333, "SIGKILL");
  expect(execFile).toHaveBeenCalledWith("/usr/bin/fusermount3", ["-uz", "--", directory + "/mount"], { timeout: 5000 }, expect.any(Function));
  expect(vol.existsSync(directory)).toBe(false);
  expect(vol.readdirSync(resolve(directory, ".."))).toEqual([]);
});

it("drains the final test report after process exit", async () => {
  await start();
  child.emit("exit", 0);
  await vi.advanceTimersByTimeAsync(0);
  child.stdout.end("1..2\n# tests 2\n# pass 2\n");
  child.emit("close", 0);
  expect(await running).not.toBeInstanceOf(Error);
  expect((process.stdout as unknown as PassThrough).read().toString()).toContain("# pass 2");
});

it("does not count a failed or aborted test process as success", async () => {
  await start();
  child.stdout.end("not ok 1 - kernel case\n");
  child.emit("exit", 1);
  child.emit("close", 1);
  expect(await running).toEqual(new Error("Kernel FUSE tests failed"));
});
