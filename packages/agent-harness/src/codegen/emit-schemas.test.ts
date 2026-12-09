import { readFileSync } from "node:fs";
import { listBuiltinTemplates } from "../templates/index.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { createFs, directoryNames, readText } from "../../testing/filesystem.js";
import { mkdirFusePath, symlinkFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { runHarnessCodegen } from "./emit-schemas.js";
async function withObjectPrototypeProperties<T>(properties: Record<string, unknown>, callback: () => Promise<T> | T): Promise<T> {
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
    }
    finally {
        for (const [key, descriptor] of originals) {
            if (descriptor === undefined) {
                delete (Object.prototype as Record<string, unknown>)[key];
            }
            else {
                Object.defineProperty(Object.prototype, key, descriptor);
            }
        }
    }
}
const templateFiles = Object.fromEntries(listBuiltinTemplates().map(template => [template.ajsPath, readFileSync(template.ajsPath, "utf8")]));

describe("harness schema codegen", () => {
    it("writes all built-in harness schema files into docs/schemas/harnesses", async () => {
        const volume = await createFs(templateFiles);
        const fs = volume;
        await runHarnessCodegen({
            fs,
            repoRoot: "/repo"
        });
        await expect(directoryNames(fs, "/repo/docs/schemas/harnesses").then((entries) => [...entries].sort())).resolves.toEqual([
            "coverage-demo.schema.json",
            "experiment-demo.schema.json",
            "pipeline-demo.schema.json",
            "ralph-demo.schema.json",
            "superintendent-demo.schema.json"
        ]);
        for (const kind of [
            "coverage-demo",
            "experiment-demo",
            "pipeline-demo",
            "ralph-demo",
            "superintendent-demo"
        ]) {
            const raw = await readText(fs, `/repo/docs/schemas/harnesses/${kind}.schema.json`);
            const schema = JSON.parse(raw.toString()) as {
                $id?: string;
                $schema?: string;
                properties?: Record<string, unknown>;
            };
            expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
            expect(schema.$id).toBe(`https://poe-platform.github.io/poe-code/schemas/harnesses/${kind}.schema.json`);
            expect(schema.properties).toHaveProperty("kind");
            if (kind !== "coverage-demo") {
                expect(schema.properties).toHaveProperty("$schema");
            }
        }
    });
    it("serializes schema keys in a stable order", async () => {
        const volume = await createFs(templateFiles);
        const fs = volume;
        await runHarnessCodegen({
            fs,
            repoRoot: "/repo"
        });
        const raw = await readText(fs, "/repo/docs/schemas/harnesses/ralph-demo.schema.json");
        const lines = raw.toString().split("\n");
        expect(lines.slice(0, 4)).toEqual([
            "{",
            '  "$schema": "https://json-schema.org/draft/2020-12/schema",',
            '  "$id": "https://poe-platform.github.io/poe-code/schemas/harnesses/ralph-demo.schema.json",',
            '  "type": "object",'
        ]);
        expect(raw.toString()).toContain(`  "properties": {
    "$schema": {
      "type": "string",
      "enum": [
        "https://poe-platform.github.io/poe-code/schemas/harnesses/ralph-demo.schema.json"`);
    });
    it("rejects a generated schema symlink outside the repository", async () => {
        const volume = await createFs({ ...templateFiles,
            "/outside.json": "{\"external\":true}\n"
        });
        const fs = volume;
        await mkdirFusePath(volume, "/repo/docs/schemas/harnesses", { recursive: true });
        await symlinkFusePath(volume, "/outside.json", "/repo/docs/schemas/harnesses/pipeline-demo.schema.json");
        await expect(runHarnessCodegen({ fs, repoRoot: "/repo" })).rejects.toThrow("Generated schema output must remain inside the repository.");
        await expect(readText(fs, "/outside.json")).resolves.toBe("{\"external\":true}\n");
    });
    it("does not ignore schema realpath errors with inherited missing-path codes", async () => {
        const volume = await createFs(templateFiles);
        const rawFs = volume;
        const fs: FuseFileSystem = {
            ...rawFs,
            async lookup(parent, name, options) {
              if (new TextDecoder().decode(name) === "coverage-demo.schema.json") throw new Error("schema realpath denied");
              return rawFs.lookup(parent, name, options);
            }
        };
        await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
            await expect(runHarnessCodegen({ fs, repoRoot: "/repo" })).rejects.toThrow("schema realpath denied");
        });
    });
    it("does not remove a colliding staged schema symlink", async () => {
        const volume = await createFs({ ...templateFiles,
            "/outside.tmp": "outside-state\n"
        });
        const rawFs = volume;
        let stagedPath: string | undefined;
        const fs: FuseFileSystem = {
            ...rawFs,
            async create(parent, name, options) {
              const pathText = "/repo/docs/schemas/harnesses/" + new TextDecoder().decode(name);
              if (pathText.startsWith("/repo/docs/schemas/harnesses/.coverage-demo.schema.json.") && pathText.endsWith(".tmp")) {
                stagedPath = pathText;
                await symlinkFusePath(volume, "/outside.tmp", pathText);
                expect(options.flag).toBe("wx");
              }
              return rawFs.create!(parent, name, options);
            }
        };
        await expect(runHarnessCodegen({ fs, repoRoot: "/repo" })).rejects.toThrow();
        expect(stagedPath).toBeDefined();
        expect(await readText(volume, "/outside.tmp")).toBe("outside-state\n");
        expect((await statFusePath(volume, stagedPath as string, { followFinal: false })).type === "symlink").toBe(true);
        await expect(readText(fs, "/repo/docs/schemas/harnesses/coverage-demo.schema.json"))
            .rejects.toThrow();
    });
    it("restores previously published schemas when a later write fails", async () => {
        const volume = await createFs({ ...templateFiles,
            "/repo/docs/schemas/harnesses/coverage-demo.schema.json": "old coverage schema\n",
            "/repo/docs/schemas/harnesses/experiment-demo.schema.json": "old experiment schema\n"
        });
        const rawFs = volume;
        let writeCount = 0;
        let partialStagedPath: string | undefined;
        const paths = new Map<Parameters<typeof rawFs.lookup>[0], string>();
        const fs: FuseFileSystem = {
            ...rawFs,
            async create(parent, name, options) {
              const entry = await rawFs.create!(parent, name, options);
              paths.set(entry.ino, "/repo/docs/schemas/harnesses/"+new TextDecoder().decode(name));
              return entry;
            },
            async write(ino, fh, offset, data, options) {
              writeCount++;
              if (writeCount === 2) {
                partialStagedPath = paths.get(ino);
                await rawFs.write!(ino, fh, offset, new TextEncoder().encode("partial schema\n"), options);
                throw new Error("simulated later schema failure");
              }
              return rawFs.write!(ino, fh, offset, data, options);
            }
        };
        await expect(runHarnessCodegen({ fs, repoRoot: "/repo" })).rejects.toThrow("simulated later schema failure");
        await expect(readText(fs, "/repo/docs/schemas/harnesses/coverage-demo.schema.json"))
            .resolves.toBe("old coverage schema\n");
        await expect(readText(fs, "/repo/docs/schemas/harnesses/experiment-demo.schema.json"))
            .resolves.toBe("old experiment schema\n");
        expect(partialStagedPath).toMatch(/^\/repo\/docs\/schemas\/harnesses\/\..+\.schema\.json\..+\.tmp$/);
        await expect(readText(fs, partialStagedPath ?? "")).rejects.toThrow();
    });
    it("restores previously published schemas when a later publish rename fails", async () => {
        const volume = await createFs({ ...templateFiles,
            "/repo/docs/schemas/harnesses/coverage-demo.schema.json": "old coverage schema\n",
            "/repo/docs/schemas/harnesses/experiment-demo.schema.json": "old experiment schema\n"
        });
        const rawFs = volume;
        const fs: FuseFileSystem = {
            ...rawFs,
            async rename(fromParent, fromName, toParent, toName, options) {
              const fromText = new TextDecoder().decode(fromName);
              if (fromText.startsWith(".experiment-demo.schema.json.") && fromText.endsWith(".tmp")) throw new Error("simulated schema publish failure");
              return rawFs.rename!(fromParent, fromName, toParent, toName, options);
            }
        };
        await expect(runHarnessCodegen({ fs, repoRoot: "/repo" })).rejects.toThrow("simulated schema publish failure");
        await expect(readText(fs, "/repo/docs/schemas/harnesses/coverage-demo.schema.json"))
            .resolves.toBe("old coverage schema\n");
        await expect(readText(fs, "/repo/docs/schemas/harnesses/experiment-demo.schema.json"))
            .resolves.toBe("old experiment schema\n");
        await expect(directoryNames(fs, "/repo/docs/schemas/harnesses").then((entries) => [...entries].sort())).resolves.toEqual(["coverage-demo.schema.json", "experiment-demo.schema.json"]);
    });
});
