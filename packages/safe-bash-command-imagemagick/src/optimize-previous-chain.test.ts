import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

const input = [
  "(", "-size", "2x1", "-delay", "1x24", "-dispose", "None", "xc:red", "-repage", "4x3+1+0", ")",
  "(", "-size", "1x1", "-delay", "10", "-dispose", "Previous", "xc:blue", "-repage", "4x3+2+1", ")",
  "(", "-size", "1x1", "-delay", "1x3", "-dispose", "Previous", "xc:yellow", "-repage", "4x3+0+2", ")",
  "(", "-size", "1x1", "-delay", "5x50", "-dispose", "None", "xc:white", "-repage", "4x3+3+0", ")",
  "-loop", "4", "-background", "black",
];
// Recorded with ImageMagick 7.1.2-35 and 7.1.2-38, before GIF encoding.
const metadata = "0:4x3+0+0:1:None;1:1x1+2+1:10:Previous;2:1x1+0+2:1:Previous;3:1x1+3+0:5:Previous;";
const format = ["-format", "%s:%wx%h%O:%T:%D;", "info:"];

it.each(["10", "7x1000"])("restores consecutive transient frames with delay %s synchronously", delay => {
  const frames = input.map(value => value === "10" ? delay : value);
  expect(runMagickCliSync([...frames, "-coalesce", "-layers", "OptimizeFrame", ...format], new Map()))
    .toMatchObject({ exitCode: 0, stderr: "", stdout: metadata.replace(":10:", delay === "10" ? ":10:" : ":7:") });
});

it("ends a restoration chain when later frames retain the new pixel", () => {
  expect(runMagickCliSync([...input,
    "(", "-size", "1x1", "-delay", "7", "-dispose", "None", "xc:cyan", "-repage", "4x3+1+2", ")",
    "-coalesce", "-layers", "OptimizeFrame", ...format], new Map()))
    .toMatchObject({ exitCode: 0, stderr: "", stdout:
      "0:4x3+0+0:1:None;1:1x1+2+1:10:Previous;2:1x1+0+2:1:Previous;3:1x1+3+0:5:None;4:1x1+1+2:7:None;" });
});

for (const retained of [false, true]) {
  for (const options of [["-coalesce", "-layers", "OptimizeFrame"], ["-layers", "Optimize"]]) {
    it(`restores consecutive transient frames and preserves playback (retained=${retained}, ${options.join(" ")})`, async () => {
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      const files = new Map<string, Uint8Array>();
      const context = retained ? { filesystem, cwd: "/" } : files;
      expect(await runMagickCli([...input, ...options, "-write", "out.gif", ...format], context))
        .toMatchObject({ exitCode: 0, stderr: "", stdout: metadata });
      expect(await runMagickCli([...input, "-coalesce", "-depth", "8", "rgba:before"], context))
        .toMatchObject({ exitCode: 0, stderr: "" });
      expect(await runMagickCli([...input, ...options, "-coalesce", "-depth", "8", "rgba:after"], context))
        .toMatchObject({ exitCode: 0, stderr: "" });
      const before = retained ? await readFuseFile(filesystem, "/before") : files.get("before");
      expect(retained ? await readFuseFile(filesystem, "/after") : files.get("after")).toEqual(before);
      const gif = decodeImage(retained ? await readFuseFile(filesystem, "/out.gif") : files.get("out.gif")!, { animated: true });
      expect(gif).toMatchObject({ delay: [40, 100, 330, 100], loop: 4 });
      expect(gif.data).toEqual(before);
    });
  }
}

it.each([false, true])("clears opaque base pixels before a transparent replacement (retained=%s)", async retained => {
  const frames = ["-size", "4x3",
    "(", "xc:none", "-fill", "red", "-draw", "point 1,0", ")",
    "(", "xc:none", "-fill", "red", "-draw", "point 1,0", "-fill", "blue", "-draw", "point 3,2", ")",
    "(", "xc:none", "-fill", "lime", "-draw", "point 0,1", ")",
  ];
  const files = new Map<string, Uint8Array>();
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const context = retained ? { filesystem, cwd: "/" } : files;
  expect(await runMagickCli([...frames, "-background", "white", "-alpha", "remove", "-depth", "8", "rgb:before"], context)).toMatchObject({ exitCode: 0, stderr: "" });
  expect(await runMagickCli([...frames, "-layers", "OptimizeFrame", "-coalesce", "-background", "white", "-alpha", "remove", "-depth", "8", "rgb:after"], context))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(retained ? await readFuseFile(filesystem, "/after") : files.get("after"))
    .toEqual(retained ? await readFuseFile(filesystem, "/before") : files.get("before"));
});
