import { mkdirFusePath, symlinkFusePath, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import path from "node:path";
import { createFs as createMemFs, readText } from "../../../../tests/helpers/config-filesystem.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { describe, expect, it, vi } from "vitest";
import { createJobRegistry, type JobEntry } from "./jobs.js";
import { createStateManager } from "./index.js";

function createJob(id: string, overrides: Partial<JobEntry> = {}): JobEntry {
  return {
    id,
    env_id: `env-${id}`,
    env_kind: "host",
    tool: "npm",
    argv: ["run", "test"],
    cwd: "/repo",
    started_at: "2026-05-03T12:00:00.000Z",
    status: "pending",
    ...overrides
  };
}

async function withLegacyTempName<Result>(operation: () => Promise<Result>): Promise<Result> {
  const dateSpy = vi.spyOn(Date, "now").mockReturnValue(1_234);
  const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);

  try {
    return await operation();
  } finally {
    dateSpy.mockRestore();
    randomSpy.mockRestore();
  }
}

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

describe("JobRegistry", () => {
  it("persists runtime reattach context with a job", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);

    await registry.put(
      createJob("job-1", {
        reattach_context: { backend: "test", context: "remote-linux-profile" }
      })
    );

    await expect(registry.get("job-1")).resolves.toMatchObject({
      reattach_context: { backend: "test", context: "remote-linux-profile" }
    });
  });

  it("preserves concurrent updates", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);

    await registry.put(createJob("job-1"));
    await Promise.all([
      registry.update("job-1", { status: "running" }),
      registry.update("job-1", { exit_code: 0 }),
      registry.update("job-1", { exited_at: "2026-05-03T12:01:00.000Z" }),
      registry.update("job-1", { log_file: "/logs/job-1.log" })
    ]);

    await expect(registry.get("job-1")).resolves.toEqual({
      ...createJob("job-1"),
      status: "running",
      exit_code: 0,
      exited_at: "2026-05-03T12:01:00.000Z",
      log_file: "/logs/job-1.log"
    });
  });

  it("ignores partial temp files left behind by interrupted atomic writes", async () => {
    const job = createJob("job-1", { status: "running" });
    const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
    const fs = await createMemFs({
      [path.join(jobsDir, "job-1.json")]: `${JSON.stringify(job, null, 2)}\n`,
      [path.join(jobsDir, "job-1.json.tmp")]: "{"
    });
    const registry = createJobRegistry("/home/tester", fs);

    await expect(registry.get("job-1")).resolves.toEqual(job);
    await expect(registry.list()).resolves.toEqual([job]);
  });

  it("preserves the stored job when a partial temp write fails", async () => {
    const job = createJob("job-1", { status: "running" });
    const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
    const jobPath = path.join(jobsDir, "job-1.json");
    const base = await createMemFs({
      [jobPath]: `${JSON.stringify(job, null, 2)}\n`
    });
    let tempPath: string | undefined;
    const fs: FuseFileSystem = {
      ...base,
      async create(parent, name, options) {
  tempPath = path.join(path.dirname(jobPath), new TextDecoder().decode(name));
  return base.create!(parent, name, options);
 },
 async write(ino, fh, offset, bytes, options) {
  await base.write!(ino, fh, offset, bytes.subarray(0, 1), options);
  throw new Error("jobs disk full");
 }
    };

    await expect(createJobRegistry("/home/tester", fs).update("job-1", {
      status: "exited"
    })).rejects.toThrow("jobs disk full");

    await expect(createJobRegistry("/home/tester", base).get("job-1")).resolves.toEqual(job);
    expect(tempPath).toBeDefined();
    await expect(readText(base, tempPath ?? "")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("removes partial job temp files after inherited existing-path errors", async () => {
    const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
    const jobPath = path.join(jobsDir, "job-1.json");
    const base = await createMemFs();
    let tempPath: string | undefined;
    const fs: FuseFileSystem = {
      ...base,
      async create(parent, name, options) {
  tempPath = path.join(path.dirname(jobPath), new TextDecoder().decode(name));
  return base.create!(parent, name, options);
 },
 async write(ino, fh, offset, bytes, options) {
  await base.write!(ino, fh, offset, bytes.subarray(0, 1), options);
  throw new Error("job temp exists");
 }
    };

    await withObjectPrototypeProperties({ code: "EEXIST" }, async () => {
      await expect(createJobRegistry("/home/tester", fs).put(createJob("job-1"))).rejects.toThrow(
        "job temp exists"
      );
    });

    expect(tempPath).toBeDefined();
    await expect(readText(base, tempPath ?? "")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("preserves rename failures when temporary cleanup also rejects", async () => {
    const base = await createMemFs();
    const fs: FuseFileSystem = {
      ...base,
      async rename() {
        throw new Error("rename offline");
      },
      async unlink(parent, name, options) {
        if (new TextDecoder().decode(name).includes(".tmp")) {
          throw new Error("temp cleanup denied");
        }
        await base.unlink!(parent, name, options);
      }
    };

    await expect(createJobRegistry("/home/tester", fs).put(createJob("job-1"))).rejects.toThrow(
      "rename offline"
    );
  });

  it("ignores job records whose id does not match their filename", async () => {
    const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
    const fs = await createMemFs({
      [path.join(jobsDir, "requested-job.json")]:
        `${JSON.stringify(createJob("other-job"), null, 2)}\n`
    });
    const registry = createJobRegistry("/home/tester", fs);

    await expect(registry.get("requested-job")).resolves.toBeNull();
    await expect(registry.list()).resolves.toEqual([]);
  });

  it("rejects non-finite job exit codes before persisting them", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);

    await expect(
      registry.put(createJob("job-1", { exit_code: Number.POSITIVE_INFINITY }))
    ).rejects.toThrow("Invalid job entry.");
    await expect(registry.put(createJob("job-2", { exit_code: 1.5 }))).rejects.toThrow(
      "Invalid job entry."
    );
    await expect(registry.get("job-1")).resolves.toBeNull();
    await expect(registry.get("job-2")).resolves.toBeNull();
  });

  it("filters listed jobs by status, tool, env kind, and env id", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);
    const runningNpm = createJob("running-npm", { status: "running" });
    const exitedNpm = createJob("exited-npm", {
      status: "exited",
      exit_code: 0,
      exited_at: "2026-05-03T12:01:00.000Z"
    });
    const runningNode = createJob("running-node", {
      status: "running",
      tool: "node",
      env_kind: "host",
      env_id: "env-special"
    });

    await registry.put(runningNpm);
    await registry.put(exitedNpm);
    await registry.put(runningNode);

    await expect(registry.list({ status: "running" })).resolves.toEqual([runningNode, runningNpm]);
    await expect(registry.list({ status: "running", tool: "node" })).resolves.toEqual([
      runningNode
    ]);
    await expect(registry.list({ env_kind: "host", env_id: "env-special" })).resolves.toEqual([
      runningNode
    ]);
  });

  it("lists the newest jobs first and caps them with a limit", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);
    const stale = createJob("stale", { started_at: "2026-05-03T12:00:00.000Z" });
    const recent = createJob("recent", { started_at: "2026-07-10T12:00:00.000Z" });
    const newest = createJob("newest", { started_at: "2026-07-14T12:00:00.000Z" });

    await registry.put(stale);
    await registry.put(recent);
    await registry.put(newest);

    await expect(registry.list()).resolves.toEqual([newest, recent, stale]);
    await expect(registry.list({ limit: 2 })).resolves.toEqual([newest, recent]);
  });

  it("drops jobs started before a since window but keeps unknown start times", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);
    const stale = createJob("stale", { started_at: "2026-05-03T12:00:00.000Z" });
    const recent = createJob("recent", { started_at: "2026-07-14T12:00:00.000Z" });
    const unstarted = createJob("unstarted", { started_at: "", status: "pending" });

    await registry.put(stale);
    await registry.put(recent);
    await registry.put(unstarted);

    await expect(
      registry.list({ since: new Date("2026-07-01T00:00:00.000Z") })
    ).resolves.toEqual([recent, unstarted]);
  });

  it("removes a job file", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);

    await registry.put(createJob("job-1"));
    await registry.remove("job-1");

    await expect(registry.get("job-1")).resolves.toBeNull();
  });

  it("rejects job ids that would escape the jobs directory", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);
    const escapedJob = createJob("../outside");

    await expect(registry.put(escapedJob)).rejects.toThrow("Invalid job id.");
    await expect(registry.get("../outside")).rejects.toThrow("Invalid job id.");
    await expect(registry.update("../outside", { status: "running" })).rejects.toThrow(
      "Invalid job id."
    );
    await expect(registry.remove("../outside")).rejects.toThrow("Invalid job id.");
  });

  it("rejects reads, writes, and removals through a symlinked jobs directory", async () => {
    const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
    const outsideDir = "/outside/jobs";
    const fs = await createMemFs({
        [path.join(outsideDir, "external.json")]:
          `${JSON.stringify(createJob("external"), null, 2)}\n`
      });

    await mkdirFusePath(fs, path.dirname(jobsDir), { recursive: true });
    await symlinkFusePath(fs, outsideDir, jobsDir);
    const registry = createJobRegistry("/home/tester", fs);

    await expect(registry.put(createJob("job-1"))).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
    await expect(registry.list()).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
    await expect(registry.remove("external")).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
    await expect(readText(fs, path.join(outsideDir, "external.json"))).resolves.toContain(
      '"id": "external"'
    );
  });

  it("rejects reads and writes through a symlinked runtime state directory", async () => {
    const stateDir = path.join("/home/tester", ".poe-code", "state");
    const outsideJobsDir = "/outside/state/jobs";
    const fs = await createMemFs({
      [path.join(outsideJobsDir, "external.json")]:
        `${JSON.stringify(createJob("external"), null, 2)}\n`
    });
    await mkdirFusePath(fs, path.dirname(stateDir), { recursive: true });
    await symlinkFusePath(fs, "/outside/state", stateDir);
    const registry = createJobRegistry("/home/tester", fs);

    await expect(registry.list()).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
    await expect(registry.put(createJob("job-1"))).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
    await expect(registry.remove("external")).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
    await expect(
      readText(fs, path.join(outsideJobsDir, "external.json"))
    ).resolves.toContain('"id": "external"');
  });

  it("rejects reads through a symlinked job state file", async () => {
    const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
    const outsidePath = "/outside/job-1.json";
    const fs = await createMemFs({
      [outsidePath]: `${JSON.stringify(createJob("job-1"), null, 2)}\n`
    });
    await mkdirFusePath(fs, jobsDir, { recursive: true });
    await symlinkFusePath(fs, outsidePath, path.join(jobsDir, "job-1.json"));
    const registry = createJobRegistry("/home/tester", fs);

    await expect(registry.get("job-1")).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
    await expect(registry.list()).rejects.toThrow(
      "Refusing runtime job state access through symbolic link"
    );
  });

  it("does not follow a preexisting legacy job temp path symlink", async () => {
    await withLegacyTempName(async () => {
      const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
      const jobPath = path.join(jobsDir, "job-1.json");
      const outsidePath = "/outside/job-tmp.json";
      const legacyTempPath = `${jobPath}.${process.pid}.1234.i.tmp`;
      const fs = await createMemFs({ [outsidePath]: "outside-job\n" });
      await mkdirFusePath(fs, jobsDir, { recursive: true });
      await symlinkFusePath(fs, outsidePath, legacyTempPath);

      const registry = createJobRegistry("/home/tester", fs);
      const job = createJob("job-1");

      await registry.put(job);

      await expect(readText(fs, outsidePath)).resolves.toBe("outside-job\n");
      const jobStat = await statFusePath(fs, jobPath, { followFinal: false });
      expect(jobStat?.type === "symlink").toBe(false);
      await expect(registry.get("job-1")).resolves.toEqual(job);
    });
  });

  it("does not remove a colliding job temp symlink it did not create", async () => {
    const jobsDir = path.join("/home/tester", ".poe-code", "state", "jobs");
    const jobPath = path.join(jobsDir, "job-1.json");
    const outsidePath = "/outside/job-tmp.json";
    const base = await createMemFs({ [outsidePath]: "outside-job\n" });
    await mkdirFusePath(base, jobsDir, { recursive: true });

    let tempPath: string | undefined;
    const fs: FuseFileSystem = {
      ...base,
      async create(parent, name, options) {
  tempPath = path.join(path.dirname(jobPath), new TextDecoder().decode(name));
  const entry = await base.symlink!(parent, name, new TextEncoder().encode(outsidePath));
  await base.forget(entry.ino, 1);
  return base.create!(parent, name, options);
 }
    };

    await expect(
      createJobRegistry("/home/tester", fs).put(createJob("job-1"))
    ).rejects.toMatchObject({
      code: "EEXIST"
    });

    expect(tempPath).toBeDefined();
    await expect(readText(fs, outsidePath)).resolves.toBe("outside-job\n");
    const tempStat = await statFusePath(fs, tempPath as string, { followFinal: false });
    expect(tempStat?.type === "symlink").toBe(true);
    await expect(createJobRegistry("/home/tester", base).get("job-1")).resolves.toBeNull();
  });

  it("rejects invalid job updates without corrupting the stored job", async () => {
    const fs = await createMemFs();
    const registry = createJobRegistry("/home/tester", fs);
    const job = createJob("job-1");

    await registry.put(job);
    await expect(
      registry.update("job-1", { status: "finished" as JobEntry["status"] })
    ).rejects.toThrow("Invalid job entry.");

    await expect(registry.get("job-1")).resolves.toEqual(job);
  });
});


it("loads the job registry for the home directory", async () => {
  const fs = await createMemFs();
  const state = createStateManager("/home/tester", fs);
  await state.jobs.put(createJob("job-1"));
  await expect(state.jobs.get("job-1")).resolves.toMatchObject({id:"job-1"});
  expect(state).not.toHaveProperty("templates");
});
