import { expect, it } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

// Verified with native ImageMagick: prefix and postfix updates both return the old value.

  it.each([
    ["kk=1;kk+=5;kk", "6"],
    ["kk=8;kk-=3;kk", "5"],
    ["kk=4;kk*=3;kk", "12"],
    ["kk=8;kk/=4;kk", "2"],
    ["kk=1;kk++;kk", "2"],
    ["kk=5;kk--;kk", "4"],
    ["kk=1;++kk;kk", "2"],
    ["kk=5;--kk;kk", "4"],
    ["kk=1;yy=kk++;yy*10+kk", "12"],
    ["kk=5;yy=--kk;yy*10+kk", "54"],
    ["kk=1;kk+=2*3;kk", "7"],
    ["kk=1;kk+=(kk=3);kk", "6"],
    ["xx=3;yy=xx*2;yy+1", "7"],
  ])(`sync: evaluates FX assignments in properties: %s`, async (expression, expected) => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:gray", "-format", `%[fx:${expression}]`, "info:out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out")!;
    expect(new TextDecoder().decode(output)).toBe(expected);
  });

  it(`sync: accumulates FX values independently for each pixel and channel`, async () => {
    const files = new Map<string, Uint8Array>();

    const args = ["-size", "4x1", "gradient:black-white", "-fx", "vv=u;vv*=0.5;vv+=0.25;vv", "-depth", "8", "rgb:out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out")!;
    expect([...output]).toEqual([64, 64, 64, 106, 106, 106, 149, 149, 149, 191, 191, 191]);
  });

it.each(["kk+=1", "kk++", "++kk", "kk=1;kk+=", "kk=1;kk++2", "kk=1;1+=2", "kk=1;++(kk)"])("rejects invalid FX assignment %s without overwriting output", async expression => {
  const sentinel = new TextEncoder().encode("keep");
  const files = new Map([["out", sentinel]]);
  const result = await runConvertCli(["xc:gray", "-fx", expression, "rgb:out"], files);
  expect(result.exitCode).toBe(1);
  expect(files.get("out")).toEqual(sentinel);
});
