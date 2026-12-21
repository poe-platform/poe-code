import { resolveFusePath } from "@poe-platform/safe-fs/runtime-core";
import { removeFusePath } from "@poe-platform/safe-fs/runtime-core";
import { createFs, readText } from "../../../tests/helpers/config-filesystem.js";
import { describe, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { TraceReference } from "@poe-code/agent-traces";
import { listTraces } from "./loader.js";

const HOME = "/trace-index-test-home";
const INDEX_DIR = "/cache/trace-index";

async function makeFs(): Promise<FuseFileSystem> {
  return await createFs({
    [`${HOME}/.claude/projects/-repo/session-a.jsonl`]: JSON.stringify({
      type: "user",
      sessionId: "claude-a",
      cwd: "/repo",
      timestamp: "2026-07-20T10:00:00.000Z",
      message: { role: "user", content: "Fix the parser" }
    })
  });
}

const failingSqlite = async (): Promise<never> => {
  const error = new Error("no sqlite in tests") as Error & { code: string };
  error.code = "ENOENT";
  throw error;
};

function baseOptions(fs: FuseFileSystem) {
  return {
    cwd: "/repo",
    homeDir: HOME,
    fs,
    allWorkspaces: true,
    indexDir: INDEX_DIR,
    sqlite: failingSqlite
  };
}

describe("listTraces index modes", () => {
  it("preserves workspace-independent spawn logs when using the index", async () => {
    const fs = await createFs({
      [`${HOME}/.poe-code/spawn-logs/20261208-022729-023-codex-spawn-one.jsonl`]:
        JSON.stringify({ event: "agent_message", text: "Checking the build" }),
      [`${HOME}/.claude/projects/-repo/session-a.jsonl`]: JSON.stringify({
        type: "user",
        sessionId: "claude-a",
        cwd: "/repo",
        message: { role: "user", content: "Fix the parser" }
      }),
      [`${HOME}/.claude/projects/-other/session-b.jsonl`]: JSON.stringify({
        type: "user",
        sessionId: "claude-b",
        cwd: "/other",
        message: { role: "user", content: "Another workspace" }
      })
    });
    const options = {
      ...baseOptions(fs),
      allWorkspaces: false
    };
    const direct = await listTraces({ ...options, index: "off" });
    const indexed = await listTraces({ ...options, index: "sync" });

    expect(direct.map((reference) => reference.id).sort()).toEqual(["claude-a", "spawn-one"]);
    expect(indexed).toEqual(direct);
  });

  it("sync mode builds the index and answers from it without full-file reads", async () => {
    const fs = await makeFs();
    const first = await listTraces({ ...baseOptions(fs), index: "sync" });
    expect(first.map((reference) => reference.id)).toEqual(["claude-a"]);
    await expect(readText(fs, `${INDEX_DIR}/manifest.json`)).resolves.toContain("shards");

    const readFileSpy = vi.spyOn(fs, "open");
    const second = await listTraces({ ...baseOptions(fs), index: "sync" });
    expect(second.map((reference) => reference.id)).toEqual(["claude-a"]);
    const trace = await resolveFusePath(fs, `${HOME}/.claude/projects/-repo/session-a.jsonl`);
    const traceReads = readFileSpy.mock.calls.filter(([ino]) => ino === trace.ino);
    await trace.forget();
    expect(traceReads).toEqual([]);
  });

  it("background mode returns stale rows immediately and revalidates once", async () => {
    const fs = await makeFs();
    const updates: TraceReference[][] = [];
    const updated = new Promise<TraceReference[]>((resolve) => {
      const initial = listTraces({
        ...baseOptions(fs),
        index: "background",
        onIndexUpdate: (references) => {
          updates.push(references);
          resolve(references);
        }
      });
      void initial.then((references) => {
        expect(references).toEqual([]);
      });
    });

    const revalidated = await updated;
    expect(revalidated.map((reference) => reference.id)).toEqual(["claude-a"]);
    expect(updates).toHaveLength(1);
  });

  it("off mode never touches the index directory", async () => {
    const fs = await makeFs();
    const references = await listTraces({ ...baseOptions(fs), index: "off" });
    expect(references.map((reference) => reference.id)).toEqual(["claude-a"]);
    await expect(readText(fs, `${INDEX_DIR}/manifest.json`)).rejects.toThrow();
  });

  it("rebuildIndex drops stale index entries", async () => {
    const fs = await makeFs();
    await listTraces({ ...baseOptions(fs), index: "sync" });
    await removeFusePath(fs, `${HOME}/.claude/projects/-repo/session-a.jsonl`);

    const rebuilt = await listTraces({ ...baseOptions(fs), index: "sync", rebuildIndex: true });
    expect(rebuilt).toEqual([]);
  });
});
