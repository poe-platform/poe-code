import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createSvgoCommand } from "./index.js";

const source = "<svg><!-- remove --><text>é</text></svg>";
// Recorded SVGO 4.1.0 CLI file bytes; data URIs are encoded once.
const cases = [
  [undefined, "<svg><text>é</text></svg>"],
  ["base64", "data:image/svg+xml;base64,PHN2Zz48dGV4dD7DqTwvdGV4dD48L3N2Zz4="],
  ["enc", "data:image/svg+xml,%3Csvg%3E%3Ctext%3E%C3%A9%3C%2Ftext%3E%3C%2Fsvg%3E"],
  ["unenc", "data:image/svg+xml,<svg><text>é</text></svg>"]
] as const;

async function run(
  datauri: string | undefined,
  selection: string,
  maxOutputBytes: number,
  output = "file"
) {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/assets", { recursive: true });
    await writeFuseFile(fs, "/assets/a.svg", new TextEncoder().encode(source));
    await writeFuseFile(
      fs,
      "/svgo.config.mjs",
      new TextEncoder().encode(
        "export default " + JSON.stringify(selection === "flag" ? {} : { datauri })
      )
    );
    let stdout = "",
      stderr = "";
    const result = await createSvgoCommand({ limits: { maxOutputBytes } }).execute({
      command: "svgo",
      args: [
        "-q",
        "assets/a.svg",
        ...(selection === "explicit" ? ["--config", "svgo.config.mjs"] : []),
        ...(selection === "flag" && datauri ? ["--datauri", datauri] : []),
        ...(output === "stdout" ? ["-o", "-"] : [])
      ],
      cwd: "/",
      env: {},
      fs,
      signal: new AbortController().signal,
      stdin: toByteSource(""),
      stdout: {
        async write(bytes) {
          stdout += new TextDecoder().decode(bytes);
        }
      },
      stderr: {
        async write(bytes) {
          stderr += new TextDecoder().decode(bytes);
        }
      }
    });
    return { ...result, stdout, stderr, file: await readFuseFile(fs, "/assets/a.svg") };
  } finally {
    await fs.destroy();
  }
}

for (const selection of ["flag", "discovered", "explicit"]) {
  for (const output of ["file", "stdout"]) {
    test.each(cases)(
      `matches recorded %s ${selection} ${output} output at its byte limit`,
      async (datauri, expected) => {
        const bytes = new TextEncoder().encode(expected);
        expect(await run(datauri, selection, bytes.length, output)).toEqual({
          exitCode: 0,
          stdout: output === "stdout" ? expected : "",
          stderr: "",
          file: output === "stdout" ? new TextEncoder().encode(source) : bytes
        });
      }
    );

    test.each(cases)(
      `rejects oversized %s ${selection} ${output} output before publishing`,
      async (datauri, expected) => {
        const result = await run(
          datauri,
          selection,
          new TextEncoder().encode(expected).length - 1,
          output
        );
        expect(result).toMatchObject({
          exitCode: 1,
          stdout: "",
          file: new TextEncoder().encode(source)
        });
        expect(result.stderr).toContain("output byte limit exceeded");
      }
    );
  }
}
