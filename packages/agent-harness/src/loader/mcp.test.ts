import { createFs, seedFs } from "../../testing/filesystem.js";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
let vol: FuseFileSystem;
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dump, makeMcpModule } from "@poe-code/safe-js";
vi.mock("#harness-platform", async (importOriginal) => ({ ...await importOriginal<typeof import("../platform.js")>(), openDefaultFileSystem: async () => ({ ...vol, destroy: async () => { } }) }));
const { runHarnessPair } = await import("./run.js");
describe("managed MCP through the harness loader", () => {
    beforeEach(async () => vol = await createFs());
    it.each(["2026-07-28", "2025-11-25"])("rebinds named methods without reconnecting or repeating completed tools (%s)", async (version) => {
        await seedFs(vol, {
            "/repo/test.md": "---\nkind: test\nversion: 1\n---\n",
            "/repo/test.ajs": 'import {server,client} from "mcp"; export default async(frontmatter)=>{const docs=await client(server("docs")); return await docs.tool("echo",{value:7});};'
        });
        const methods: string[] = [];
        const fetch = async (_input: string | URL, init?: RequestInit) => {
            if (init?.method === "GET")
                return new Response(null, { status: 405 });
            if (init?.method === "DELETE") {
                methods.push("close");
                return new Response(null, { status: 204 });
            }
            const request = JSON.parse(String(init?.body));
            methods.push(request.method);
            if (request.id === undefined)
                return new Response(null, { status: 202 });
            if (request.method === "server/discover" && version !== "2026-07-28") {
                return Response.json({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } });
            }
            const result = request.method === "server/discover"
                ? {
                    resultType: "complete",
                    supportedVersions: [version],
                    capabilities: { tools: {} },
                    ttlMs: 0,
                    cacheScope: "private"
                }
                : request.method === "initialize"
                    ? {
                        protocolVersion: request.params.protocolVersion,
                        capabilities: { tools: {} },
                        serverInfo: { name: "test", version: "1" }
                    }
                    : { ...(version === "2026-07-28" ? { resultType: "complete" } : {}), content: [{ type: "text", text: "7" }] };
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
                headers: { "content-type": "application/json", "mcp-session-id": "test" }
            });
        };
        const options = {
            modulesFor: () => ({
                mcp: makeMcpModule({ servers: { docs: { url: "https://example.test/mcp" } }, fetch })
            }),
            snapshotPath: "/repo/snapshot.json"
        };
        let result = await runHarnessPair("/repo/test.md", options);
        expect(result).toMatchObject({ ok: true, returnValue: { content: [{ text: "7" }] } });
        expect(methods).toContain("server/discover");
        expect(methods.includes("initialize")).toBe(version !== "2026-07-28");
        expect(methods.at(-1)).toBe(version === "2026-07-28" ? "tools/call" : "close");
        const count = methods.length;
        for (let generation = 0; generation < 2; generation++) {
            await writeFuseFile(vol, options.snapshotPath, new TextEncoder().encode(await dump(result)));
            result = await runHarnessPair("/repo/test.md", options);
            expect(result).toMatchObject({ ok: true, returnValue: { content: [{ text: "7" }] } });
        }
        expect(methods).toHaveLength(count);
    });
});
