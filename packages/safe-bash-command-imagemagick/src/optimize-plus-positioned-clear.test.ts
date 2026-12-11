import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  for (const vertical of [false, true]) {
    it.each(["Background", "None"])(`sync optimizes positioned frames with middle %s disposal (vertical=${vertical})`, async disposal => {
      const canvas = vertical ? "1x3" : "3x1";
      const middle = vertical ? "+0+1" : "+1+0", last = vertical ? "+0+2" : "+2+0";
      const input = ["-size", "1x1", "-delay", "7",
        "(", "xc:red", "-repage", `${canvas}+0+0`, "-set", "dispose", "None", ")",
        "(", "xc:lime", "-repage", `${canvas}${middle}`, "-set", "dispose", disposal, ")",
        "(", "xc:blue", "-repage", `${canvas}${last}`, "-set", "dispose", "None", ")", "-coalesce"];

      const files = new Map<string, Uint8Array>();
      const run = async (output: string[]) => {
        const args = [...input, ...output];

        return runConvertCliSync(args, files);
      };
      const pixels = disposal === "Background"
        ? "ff0000ffffffffffffff000000ff00ffffffff0000ffffff0000ff"
        : "ff0000ffffffffffffff000000ff00ffffffff000000ff000000ff";
      for (const optimize of [false, true]) {
        const result = await run([...(optimize ? ["-layers", "OptimizePlus", "-coalesce"] : []),
          "-background", "white", "-alpha", "remove", "-depth", "8", "rgb:-"]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(pixels);
      }
      expect(await run(["-layers", "OptimizePlus", "-format", "%wx%h:%g:%D:%T;", "info:"])).toMatchObject({
        exitCode: 0, stderr: "",
        stdout: `${canvas}:${canvas}+0+0:None:7;1x1:${canvas}${middle}:${disposal}:7;1x1:${canvas}${last}:${disposal}:7;`,
      });
    });
  }
