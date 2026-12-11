import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, after conversion back to sRGB.
const unchanged = "22222280888888c022222280";
const cases = ["Gray", "LinearGray"].flatMap(space => [
    { space, channel: "R", statistic: "Maximum", expected: "88888880888888c088888880" },
    { space, channel: "R", statistic: "Median", expected: "22222280222222c022222280" },
    ...["G", "B"].flatMap(channel => ["Maximum", "Median"].map(statistic => ({ space, channel, statistic, expected: unchanged }))),
    { space, channel: "A", statistic: "Median", expected: "222222808888888022222280" },
    { space, channel: "", statistic: "Maximum", expected: "888888c0888888c0888888c0" },
]);
cases.push({ space: "sRGB", channel: "R", statistic: "Maximum", expected: "88222280888888c088222280" });

it.each(cases)(`sync: $space $channel $statistic respects logical gray channels`, async ({ space, channel, statistic, expected }) => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:#22222280", "xc:#888888c0", "xc:#22222280", "+append", "-colorspace", space,
        ...(channel ? ["-channel", channel] : []), "-statistic", statistic, "3x1", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:-"];
    const stdout: number[] = [];
    const stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, stderr).toBe(0);
    expect(result.stderr).toBe("");
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
