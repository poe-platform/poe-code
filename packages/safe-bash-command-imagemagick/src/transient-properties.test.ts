import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

const cases = [
  { edits: ["-set", "option:thing", "CAT", "-set", "label", "%[option:thing]"], label: "CAT" },
  { edits: ["-set", "option:thing", "CAT", "-set", "label", "%[thing]"], label: "CAT" },
  { edits: ["-set", "artifact:thing", "CAT", "-set", "label", "%[thing]"], label: "CAT" },
  { edits: ["-set", "artifact:thing", "CAT", "-set", "label", "%[artifact:thing]"], label: "CAT" },
  { edits: ["-set", "option:note", "OVERRIDE", "-set", "label", "%[note]:%[option:note]"], label: "original:OVERRIDE" },
  { edits: ["-set", "option:note", "OPTION", "-set", "artifact:note", "ARTIFACT", "-set", "label", "%[note]:%[artifact:note]:%[option:note]"], label: "original:ARTIFACT:OPTION" },
  { edits: ["-set", "option:thing", "OPTION", "-set", "artifact:thing", "ARTIFACT", "-set", "label", "%[thing]"], label: "ARTIFACT" },
  { edits: ["-set", "option:thing", "CAT", "-set", "label", "%[thing]", "-set", "option:thing", "DOG", "-set", "label", "%[label]:%[thing]:%[option:thing]"], label: "CAT:DOG:DOG" },
];

for (const mode of ["buffered", "retained", "command"]) {
  for (const { edits, label } of cases) {
    it(`expands ${edits.join(" ")} through ${mode}`, async () => {
      const fixture = readFileSync(new URL("./fixtures/property-note.png", import.meta.url));
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/in.png", fixture);
      await writeFuseFile(fs, "/out.png", new TextEncoder().encode("keep"));
      const files = new Map([["/in.png", new Uint8Array(fixture)], ["/out.png", new TextEncoder().encode("keep")]]);
      const args = ["/in.png", ...edits, "/out.png"];
      if (mode === "command") {
        expect(await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async () => {} }
        })).toMatchObject({ exitCode: 0 });
      } else {
        expect(await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files))
          .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const output = mode === "buffered" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png");
      {
        expect(readImageMetadata(output).properties?.label).toBe(label);
        expect(Array.from(decodeImage(output).data)).toEqual(Array.from({ length: 6 }, () => [200, 89, 30, 255]).flat());
      }
    });
  }
}
