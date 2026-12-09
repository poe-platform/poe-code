import { createFs, seedFs } from "../../testing/filesystem.js";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
let vol: FuseFileSystem;
import { beforeEach, describe, expect, it, vi } from "vitest";
// Loader tests cover real lint admission; these tests exercise every captured
// replay through the real interpreter, schema extraction, and source hashes.
vi.mock("@poe-code/safe-js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@poe-code/safe-js")>();
    return { ...actual, lint: vi.fn(() => []) };
});
vi.mock("#harness-platform", async (importOriginal) => ({ ...await importOriginal<typeof import("../platform.js")>(), openDefaultFileSystem: async () => ({ ...vol, destroy: async () => { } }) }));
const { assertReplayEquivalent } = await import("./replay-equivalence.js");
const api = await import("../index.js");
const { lint } = await import("@poe-code/safe-js");
describe("assertReplayEquivalent", () => {
    beforeEach(async () => {
        vol = await createFs();
        vi.mocked(lint).mockClear();
    });
    it("is re-exported from the package entrypoint", () => {
        expect(api.assertReplayEquivalent).toBe(assertReplayEquivalent);
    });
    it("gates a deterministic harness through captured and completed snapshots", async () => {
        const mdPath = "/repo/harness/deterministic.md";
        await seedFs(vol, {
            [mdPath]: "---\nkind: deterministic\nversion: 1\n---\n",
            "/repo/harness/deterministic.ajs": 'import { now } from "time"; export default async (frontmatter) => ({ kind: frontmatter.kind, value: await now() });'
        });
        await expect(assertReplayEquivalent(mdPath, deterministicModulesFor)).resolves.toBeUndefined();
        expect(lint).toHaveBeenCalled();
    });
    it("replays unseeded Math.random through every captured and completed snapshot", async () => {
        const mdPath = "/repo/harness/random.md";
        await seedFs(vol, {
            [mdPath]: "---\nkind: random\nversion: 1\n---\n",
            "/repo/harness/random.ajs": "export default async (frontmatter) => Math.random();"
        });
        await expect(assertReplayEquivalent(mdPath, deterministicModulesFor)).resolves.toBeUndefined();
    });
    it("replays mixed built-in randomness and time through completed snapshots", async () => {
        const mdPath = "/repo/harness/mixed-random.md";
        await seedFs(vol, {
            [mdPath]: "---\nkind: mixed-random\nversion: 1\n---\n",
            "/repo/harness/mixed-random.ajs": [
                'import * as time from "time";',
                "export default async (frontmatter) => [Math.random(), time.random(), time.uuid(), time.now(), Math.random()];"
            ].join("\n")
        });
        await expect(assertReplayEquivalent(mdPath, deterministicModulesFor)).resolves.toBeUndefined();
    });
    it("replays a snapshot captured before any await resolves", async () => {
        const mdPath = "/repo/harness/before-await.md";
        const step = vi.fn(async () => "alpha");
        await seedFs(vol, {
            [mdPath]: "---\nkind: before-await\nversion: 1\n---\n",
            "/repo/harness/before-await.ajs": [
                'import { step } from "host";',
                "export default async (frontmatter) => {",
                "  const value = await step('first');",
                "  return value.concat(':done');",
                "};"
            ].join("\n")
        });
        await expect(assertReplayEquivalent(mdPath, () => ({
            host: {
                step
            }
        }))).resolves.toBeUndefined();
        expect(step).toHaveBeenCalledTimes(1);
    });
    it("replays the completed snapshot without re-executing host side effects", async () => {
        const mdPath = "/repo/harness/after-last-await.md";
        const value = vi.fn(async () => "cached");
        let modulesForCalls = 0;
        await seedFs(vol, {
            [mdPath]: "---\nkind: after-last-await\nversion: 1\n---\n",
            "/repo/harness/after-last-await.ajs": [
                'import { value } from "host";',
                "export default async (frontmatter) => {",
                "  const result = await value();",
                "  return result;",
                "};"
            ].join("\n")
        });
        await expect(assertReplayEquivalent(mdPath, () => {
            modulesForCalls += 1;
            return {
                host: {
                    value
                }
            };
        })).resolves.toBeUndefined();
        expect(value).toHaveBeenCalledTimes(1);
        expect(modulesForCalls).toBeGreaterThan(1);
    });
    it("surfaces sourceHash mismatches from tampered snapshots", async () => {
        const mdPath = "/repo/harness/tampered.md";
        const ajsPath = "/repo/harness/tampered.ajs";
        await seedFs(vol, {
            [mdPath]: "---\nkind: tampered\nversion: 1\n---\n",
            [ajsPath]: [
                'import { tamper } from "host";',
                "export default async (frontmatter) => {",
                "  await tamper();",
                "  return 'original';",
                "};"
            ].join("\n")
        });
        await expect(assertReplayEquivalent(mdPath, () => ({
            host: {
                async tamper() {
                    await writeFuseFile(vol, ajsPath, new TextEncoder().encode([
                        'import { tamper } from "host";',
                        "export default async (frontmatter) => {",
                        "  await tamper();",
                        "  return 'changed';",
                        "};"
                    ].join("\n")));
                }
            }
        }))).rejects.toThrow("source changed since snapshot was taken");
    });
});
function deterministicModulesFor() {
    return {
        agent: {
            async spawn(_agent: string, options: {
                prompt: string;
            }) {
                return {
                    durationMs: 1,
                    exitCode: 0,
                    stderr: "",
                    stdout: "",
                    summary: `stub:${options.prompt.split("\n", 1)[0]}`
                };
            }
        },
        log: {
            event() { }
        }
    };
}
