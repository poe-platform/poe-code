import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";

// One-pixel GIF87a: preserve the screen descriptor, palette, LZW data and trailer.
const screen = "010001008000004c6971ff0000";
const image = "2c00000000010001000002024c01003b";

describe.each(["buffered", "retained"] as const)("GIF comment version (%s)", route => {
  it.each([
    { name: "adds a comment to GIF87a", version: "87a", previous: "", value: "Photo", comment: "21fe0550686f746f00", outputVersion: "89a" },
    { name: "adds an empty comment to GIF87a", version: "87a", previous: "", value: "", comment: "21fe00", outputVersion: "89a" },
    { name: "splits a 256-byte comment into sub-blocks", version: "87a", previous: "", value: "x".repeat(256), comment: "21feff" + "78".repeat(255) + "017800", outputVersion: "89a" },
    { name: "replaces an existing GIF89a comment", version: "89a", previous: "21fe036f6c6400", value: "Photo", comment: "21fe0550686f746f00", outputVersion: "89a" },
    { name: "preserves unannotated GIF87a on deletion", version: "87a", previous: "", value: null, comment: "", outputVersion: "87a" },
    { name: "rejects an oversized comment without changing GIF87a", version: "87a", previous: "", value: "x".repeat(65500), comment: "", outputVersion: "87a" }
  ])("$name", async ({ version, previous, value, comment, outputVersion }) => {
    const input = Buffer.concat([Buffer.from(`GIF${version}`), Buffer.from(screen + previous + image, "hex")]);
    const files = new Map([["/sample.gif", input]]);
    const filesystem = createMemoryFuseFileSystem();
    if (route === "retained") await writeFuseFile(filesystem, "/sample.gif", input);
    const options = route === "buffered" ? files : { filesystem, cwd: "/" };
    const args = value === null ? ["-d", "description"] : ["-s", "description", value];
    const result = await runSipsCli([...args, "/sample.gif"], options);
    expect(result.exitCode).toBe(value?.length === 65500 ? 1 : 0);
    if (result.exitCode) expect(result.stderr).toContain("metadata byte limit exceeded");
    const output = route === "buffered" ? files.get("/sample.gif")! : await readFuseFile(filesystem, "/sample.gif");
    expect(Buffer.from(output)).toEqual(Buffer.concat([Buffer.from(`GIF${outputVersion}`), Buffer.from(screen + comment + image, "hex")]));
    if (comment) expect((await runSipsCli(["-g", "description", "/sample.gif"], options)).stdout).toBe(`/sample.gif\n  description: ${value || "<nil>"}\n`);
  });
});
