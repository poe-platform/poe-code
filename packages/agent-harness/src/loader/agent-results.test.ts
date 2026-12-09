import { createFs, seedFs, exists, readText } from "../../testing/filesystem.js";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
let vol: FuseFileSystem;
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dump, makeAgentModule, restore } from "@poe-code/safe-js";
vi.mock("#harness-platform", async (importOriginal) => ({ ...await importOriginal<typeof import("../platform.js")>(), openDefaultFileSystem: async () => ({ ...vol, destroy: async () => { } }) }));
const { runHarnessPair } = await import("./run.js");
describe("agent result policies through the harness loader", () => {
    beforeEach(async () => vol = await createFs());
    afterEach(() => vi.restoreAllMocks());
    it("persists a first checked failure before any successful host call", async () => {
        const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await seedFs(vol, {
            "/repo/test.md": "---\nkind: stress\nversion: 1\n---\n",
            "/repo/test.ajs": 'import {spawn} from "agent"; export default async(frontmatter)=>{await spawn("codex",{prompt:"Run",check:true});};'
        });
        const spawn = vi.fn(async () => ({
            exitCode: 7,
            stdout: "partial",
            stderr: "child failed",
            summary: "partial",
            durationMs: 1
        }));
        const options = {
            modulesFor: () => ({ agent: makeAgentModule(spawn) }),
            snapshotPath: "/repo/.poe-code/harnesses/failure/snapshot.json",
            snapshotPathIsDefault: true
        };
        await expect(runHarnessPair("/repo/test.md", options)).rejects.toMatchObject({
            message: expect.stringContaining("child failed")
        });
        expect(await exists(vol, options.snapshotPath)).toBe(true);
        expect(spawn).toHaveBeenCalledOnce();
        const snapshot = JSON.parse(await readText(vol, options.snapshotPath) as string);
        expect(snapshot.executionSemantics).toBe("jobs-v9");
        expect(async () => restore(snapshot, { source: await readText(vol, "/repo/test.ajs") as string })).not.toThrow();
        expect(warning).not.toHaveBeenCalled();
    });
    it.each([
        {
            name: "retry",
            call: 'await spawn.retry("codex", {prompt:"Run"}, {maxAttempts:1,backoffMs:0})',
            expected: 7
        },
        {
            name: "checked retry",
            call: 'await spawn.retry("codex", {prompt:"Run",check:true}, {maxAttempts:1,backoffMs:0})',
            expected: ["AgentSpawnError", 7, true]
        },
        {
            name: "parallel",
            call: '(await spawn.parallel([["codex", {prompt:"Run"}]]))[0]',
            expected: 7
        },
        {
            name: "checked parallel",
            call: 'await spawn.parallel([["codex", {prompt:"Run"}]], {check:true})',
            expected: ["SpawnParallelError", 7, true]
        },
        {
            name: "aggregate",
            call: 'await spawn.parallel([["codex", {prompt:"Run",check:true}]], {failFast:false})',
            expected: ["AggregateError", 7, true]
        }
    ])("preserves $name behavior and replay", async ({ call, expected }) => {
        await seedFs(vol, {
            "/repo/test.md": "---\nkind: stress\nversion: 1\n---\n",
            "/repo/test.ajs": `import {spawn} from "agent"; export default async(frontmatter)=>{try { const result=${call}; return result.exitCode; } catch(error) { return [error.name, error.result?.exitCode ?? error.errors?.[0].result.exitCode, error instanceof Error]; }};`
        });
        const spawn = vi.fn(async () => ({
            exitCode: 7,
            stdout: "partial",
            stderr: "failed",
            summary: "partial",
            durationMs: 1
        }));
        const options = {
            modulesFor: () => ({ agent: makeAgentModule(spawn) }),
            snapshotPath: "/repo/state.json"
        };
        let result = await runHarnessPair("/repo/test.md", options);
        expect(result).toMatchObject({ ok: true, returnValue: expected });
        for (let generation = 0; generation < 2; generation++) {
            await writeFuseFile(vol, options.snapshotPath, new TextEncoder().encode(await dump(result)));
            result = await runHarnessPair("/repo/test.md", options);
            expect(result).toMatchObject({ ok: true, returnValue: expected });
        }
        expect(spawn).toHaveBeenCalledOnce();
    });
    it("preserves own function methods, cycles and aliases without invoking accessors", async () => {
        const accessor = vi.fn(() => () => "unsafe");
        const method = vi.fn(() => 7);
        const operation = Object.assign(() => 0, { again: method });
        Object.defineProperty(operation, "hidden", { value: method });
        Object.defineProperty(operation, "self", { value: operation });
        Object.defineProperty(operation, "unsafe", { get: accessor });
        await seedFs(vol, {
            "/repo/test.md": "---\nkind: stress\nversion: 1\n---\n",
            "/repo/test.ajs": 'import {operation} from "host"; export default async(frontmatter)=>{return [operation.self === operation, operation.hidden === operation.again, await operation.hidden(), typeof operation.unsafe];};'
        });
        const result = await runHarnessPair("/repo/test.md", {
            modulesFor: () => ({ host: { operation } })
        });
        expect(result).toMatchObject({ ok: true, returnValue: [true, true, 7, "undefined"] });
        expect(accessor).not.toHaveBeenCalled();
        expect(method).toHaveBeenCalledOnce();
    });
});
