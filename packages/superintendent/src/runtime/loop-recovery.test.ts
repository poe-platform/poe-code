import { readFuseDirectory, writeFuseFile, removeFusePath } from "@poe-platform/safe-fs/runtime-core";
import path from "node:path";
import { createFs, readText } from "../../testing/filesystem.js";
import { describe, expect, it, vi } from "vitest";
import { runLoop, type LoopRunners } from "./loop.js";

const docPath = "/repo/docs/plans/feature.md";
const original = `---
kind: superintendent
version: 1
builder:
  agent: claude-code
  prompt: Build
inspectors:
  quality:
    agent: claude-code
    prompt: Inspect
superintendent:
  agent: claude-code
  prompt: Review {{inspectors.quality}}
owner:
  agent: claude-code
  prompt: Approve
status:
  state: in_progress
  round: 0
  review_turn: 0
---
# Plan

## Task Board

- [ ] Task 1
`;

async function createFixture() {
  const fs = await createFs({ [docPath]: original });
  const runners: LoopRunners = {
    builder: vi.fn().mockResolvedValue({ summary: "Built", log: "Built" }),
    inspector: vi.fn().mockResolvedValue({ name: "quality", summary: "Inspected" }),
    superintendent: vi.fn().mockResolvedValue({
      summary: "Reviewed",
      transition: { action: "request_review" }
    }),
    ownerReview: vi.fn().mockResolvedValue({ transition: { action: "approve_completion" } })
  };
  const run = () => runLoop({ docPath, cwd: "/repo", homeDir: "/home/test", fs, runners });
  const recoveryFiles = async () =>
    (
      await readFuseDirectory(fs, path.dirname(docPath)).then((entries) =>
        entries.map((entry) => new TextDecoder().decode(entry.name))
      )
    )
      .map(String)
      .filter((name) => name.startsWith("feature.md.recovery-") && name.endsWith(".bak"));
  return { fs, runners, run, recoveryFiles };
}

describe("failed-role document recovery", () => {
  it.each(["builder", "inspector", "superintendent", "ownerReview"] as const)(
    "preserves independent edits during a failed %s and saves the pre-role snapshot",
    async (role) => {
      const { fs, runners, run, recoveryFiles } = await createFixture();
      let notifyStarted!: () => void;
      let failRole!: (error: Error) => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const pendingRole = new Promise<never>((_resolve, reject) => {
        failRole = reject;
      });
      let snapshot = original;
      vi.mocked(runners[role]).mockImplementationOnce(async () => {
        if (role !== "builder") snapshot = String(await readText(fs, docPath));
        notifyStarted();
        return pendingRole;
      });

      const result = run().catch((error: unknown) => error);
      await started;
      const edited = `${await readText(fs, docPath)}\nUser requirement: keep offline support.\n`;
      await writeFuseFile(fs, docPath, new TextEncoder().encode(edited));
      const failure = new Error(`${role} failed`);
      failRole(failure);

      const error = await result;
      expect(String(await readText(fs, docPath))).toBe(edited);
      const backups = await recoveryFiles();
      expect(backups).toHaveLength(1);
      const backupPath = path.join(path.dirname(docPath), backups[0]!);
      expect(String(await readText(fs, backupPath))).toBe(snapshot);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(failure.message);
      expect((error as Error).message).toContain(backupPath);
      expect((error as Error).cause).toBe(failure);
    }
  );

  it("preserves malformed live edits without parsing or replacing them", async () => {
    const { fs, runners, run, recoveryFiles } = await createFixture();
    const edited = "---\nunfinished: [\nUser's unsaved draft\n";
    vi.mocked(runners.builder).mockImplementationOnce(async () => {
      await writeFuseFile(fs, docPath, new TextEncoder().encode(edited));
      throw new Error("builder failed");
    });

    await expect(run()).rejects.toThrow("builder failed");
    expect(String(await readText(fs, docPath))).toBe(edited);
    expect(await recoveryFiles()).toHaveLength(1);
  });

  it("does not resurrect a document removed while the role runs", async () => {
    const { fs, runners, run, recoveryFiles } = await createFixture();
    vi.mocked(runners.builder).mockImplementationOnce(async () => {
      await removeFusePath(fs, docPath);
      throw new Error("builder failed");
    });

    await expect(run()).rejects.toThrow("builder failed");
    await expect(readText(fs, docPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await recoveryFiles()).toHaveLength(1);
  });

  it("retains live edits and both errors if the snapshot cannot be saved", async () => {
    const { fs, runners, run } = await createFixture();
    let edited = "";
    const failure = new Error("builder failed");
    vi.mocked(runners.builder).mockImplementationOnce(async () => {
      edited = `${await readText(fs, docPath)}\nUser requirement\n`;
      await writeFuseFile(fs, docPath, new TextEncoder().encode(edited));
      fs.create = vi.fn().mockRejectedValue(new Error("disk full"));
      throw failure;
    });

    const error = await run().catch((error: unknown) => error);
    expect(String(await readText(fs, docPath))).toBe(edited);
    expect((error as Error).message).toContain("builder failed");
    expect((error as Error).message).toContain("disk full");
    expect((error as Error).cause).toBe(failure);
  });

  it("does not create recovery files for successful roles", async () => {
    const { run, recoveryFiles } = await createFixture();
    await expect(run()).resolves.toMatchObject({ state: "completed" });
    expect(await recoveryFiles()).toEqual([]);
  });

  it("keeps separate snapshots across repeated failures", async () => {
    const { fs, runners, run, recoveryFiles } = await createFixture();
    vi.mocked(runners.builder).mockRejectedValue(new Error("builder failed"));
    await expect(run()).rejects.toThrow("builder failed");
    const firstBackup = (await recoveryFiles())[0]!;
    const edited = `${await readText(fs, docPath)}\nUser requirement\n`;
    await writeFuseFile(fs, docPath, new TextEncoder().encode(edited));

    await expect(run()).rejects.toThrow("builder failed");
    const backups = await recoveryFiles();
    expect(backups).toHaveLength(2);
    expect(String(await readText(fs, path.join(path.dirname(docPath), firstBackup)))).toBe(
      original
    );
    const secondBackup = backups.find((name) => name !== firstBackup)!;
    expect(String(await readText(fs, path.join(path.dirname(docPath), secondBackup)))).toBe(edited);
  });

  it("does not overwrite edits made while the recovery snapshot is being saved", async () => {
    const { fs, runners, run } = await createFixture();
    const create = fs.create!.bind(fs);
    let edited = "";
    fs.create = async (parent, name, options) => {
      if (new TextDecoder().decode(name).includes(".recovery-")) {
        edited = `${await readText(fs, docPath)}\nLate user requirement\n`;
        await writeFuseFile(fs, docPath, new TextEncoder().encode(edited));
      }
      return create(parent, name, options);
    };
    vi.mocked(runners.builder).mockRejectedValue(new Error("builder failed"));

    await expect(run()).rejects.toThrow("builder failed");
    expect(edited).toContain("Late user requirement");
    expect(String(await readText(fs, docPath))).toBe(edited);
  });
});
