import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli } from "./index.js";

// Native ImageMagick: three 60x60 white frames adding red, blue, then green circles.
const movie = Buffer.from("R0lGODlhPAA8APMAAP8AAP9CQv9DQ/9fX/9gYP/Kyv/u7v/+/v///wAAAAAAAAAAAAAAAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAPAA8AAAEghDJSau9OOvNu/9gKIIFAZxEMa6cIZzwKRhsXRlxftK2/eoxQa9WAOpUw5HJGCMkR0zdUxTNTUPV2BU0yAKcW08xiwx3fkyh2YOL8tYdF3AGD5Vgqbp+z+/7/4CBgoOEhYaHiImKi4yNjo+QkZKTlJWWl5iZmpucnZ6foKGio6SlCBEAIfkEAAoAAAAsAAAAADwAPACE/wAA/0JC/0ND/19f/2BgAAD/QkL/Q0P/X1//YGD//8rKysr//+7u7u7///7+/v7/////AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABcQgJI5kaZ5oqq5s675wLMMKAdyEMu8sI9zAm4DBK5YYweSNaDT+lEFBs6iAKnXTmc0aJGRnXOVXFk6OY+XgGTZIA7xrVzWNjbeeXKndhQwz9y0+UEOAMTVAOYWKi4yNjo+QkUULCQWWCQuSJw0Glp6WBg2aIw2fppaio52nnwajC6ynmZKVsZ8JmranubqfvL2WmgjABbiSsMCzkqu2rqOluqnPzK3SoyKUnpjX3N3e3+Dh4uPk5ebn6Onq6+zt7u/w8SwhACH5BAAKAAAALAAAAAA8ADwAhP8AAP9CQv9DQ/9fX/9gYACAAEKhQkOhQ1+wX2CwYAAA/0JC/0ND/19f/2Bg///KysrlysrK///u7u727u7u//7+/v/+/v7+/////wAAAAAAAAAAAAAAAAAAAAAAAAAAAAX/ICaOZGmeaKqubOu+cCzDDwHcxDPvrCTcwJtAwiuWJMHkjWg0/pRBQbP4gCp105nNGiRkZ1zlVxZOjmPl4Bk2SAO8a1c1jY23nlyp3YUMM/ctPlBDgDE1QDmFiouMjY6PkJFFEQ4Klg4RkicUC5aelgsUmiMUn6aWoqOdp58LoxGsp5mSlbGfDpq2p7m6n7y9lpoNwAq4krDAs5Krtq6jpbqpz8yt0qMilJ6Y19zd3t/g4UYQCQXmCRDfEwfm7eYHE9wT7vTm8aPs9e4HoxD69ekklfvnLoEmgvUOInSncKE5TQgcFjAoyZ/DgJLyEeQ3ah7Cex017gPJjVw7dOJSA8YIAQA7", "base64");

for (const retained of [false, true]) for (const coalesce of [["-coalesce"], ["-layers", "Coalesce"]]) {
  it.each([
    { edit: [], size: 60 },
    { edit: ["-resize", "50%"], size: 30 },
    { edit: ["-rotate", "90"], size: 60 },
  ])(`writes full GIF frames after optimize and ${coalesce.join(" ")} $edit (retained=${retained})`, async ({ edit, size }) => {
    const files = new Map([["movie.gif", new Uint8Array(movie)]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/movie.gif", movie);
    const context = retained ? { filesystem:filesystem, cwd: "/" } : files;
    expect(await runConvertCli(["movie.gif", "-layers", "Optimize", ...coalesce, ...edit,
      "-write", "full.gif", "out.gif"], context)).toMatchObject({ exitCode: 0, stderr: "" });
    for (const name of ["full.gif", "out.gif"]) {
      const output = retained ? await readFuseFile(filesystem, `/${name}`) : files.get(name)!;
      expect(decodeImage(output, { animated: true })).toMatchObject({ pages: 3, delay: [100, 100, 100], loop: 0 });
      for (const page of [0, 1, 2]) {
        expect(decodeImage(output, { page, coalesce: false })).toMatchObject({
          width: size, height: size, virtualCanvas: { width: size, height: size, x: 0, y: 0 }
        });
      }
    }
    expect(await runConvertCli(["movie.gif", ...coalesce, ...edit, "control.gif"], context)).toMatchObject({ exitCode: 0 });
    const control = retained ? await readFuseFile(filesystem, "/control.gif") : files.get("control.gif")!;
    const output = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("out.gif")!;
    expect(decodeImage(output, { animated: true }).data).toEqual(decodeImage(control, { animated: true }).data);
  });
}

it.each([false, true])("can optimize again after coalescing (retained=%s)", async retained => {
  const files = new Map([["movie.gif", new Uint8Array(movie)]]), filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/movie.gif", movie);
  expect(await runConvertCli(["movie.gif", "-layers", "Optimize", "-coalesce", "-layers", "Optimize", "out.gif"],
    retained ? { filesystem:filesystem, cwd: "/" } : files)).toMatchObject({ exitCode: 0, stderr: "" });
  const output = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("out.gif")!;
  expect(decodeImage(output, { page: 1, coalesce: false })).toMatchObject({
    width: 15, height: 15, virtualCanvas: { width: 60, height: 60, x: 23, y: 23 }
  });
  expect(decodeImage(output, { animated: true }).data).toEqual(decodeImage(movie, { animated: true }).data);
});
