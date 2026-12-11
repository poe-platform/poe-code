import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const fixtures = [
    ["push gradient fade linear 0,0 5,0 stop-color red 0% stop-color blue 100% pop gradient fill fade", "802fce8898bbc7a6639cb54399e2ad210184270add9f6d4acfaabb5d9f93cfb6"],
    ["push defs push gradient fade linear 0,0 5,0 stop-color red 0% stop-color blue 100% pop gradient pop defs fill fade", "802fce8898bbc7a6639cb54399e2ad210184270add9f6d4acfaabb5d9f93cfb6"],
    ["push gradient fade linear 0,0 0,2 stop-color red 0% stop-color blue 100% pop gradient fill fade", "f2866b4d79094c43d050c39ea83fd9c65f14b9cf73a01c7cdcb3b0264b7058d5"],
    ["push gradient fade linear 0,0 5,0 stop-color red 0% stop-color lime 40% stop-color blue 100% pop gradient fill fade", "454df4e1dedb1802f17d00b7d97f216235d21efed14693585c4a71471707d132"],
    ["push gradient fade radial 0,0 5,2 4 stop-color red 0% stop-color blue 100% pop gradient fill fade", "6b5e44499fb16e446aba0f0dbb4bc295feb5e27950df751f76db648457573ab3"],
    ["push gradient fade linear 0,0 5,0 stop-color red 0 stop-color blue 1 pop gradient fill fade push graphic-context fill lime pop graphic-context", "802fce8898bbc7a6639cb54399e2ad210184270add9f6d4acfaabb5d9f93cfb6"],
    ["push gradient fade linear 0,0 5,0 stop-color red 0 stop-color blue 1 pop gradient fill fade fill red", "604af6413b368fb247fa6ce2f321f7ef960801dcca560e2def01bd5f72f17973"],
    ["fill red", "604af6413b368fb247fa6ce2f321f7ef960801dcca560e2def01bd5f72f17973"],
];

    it.each(fixtures)(`sync: renders %s`, async (drawing, hash) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "6x3", "xc:white", "-draw", `${drawing} rectangle 0,0 5,2`, "-depth", "8", "rgb:out.rgb"];

        const stderr = "";

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, JSON.stringify(result) + stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out.rgb")!;
        expect(output.length).toBe(54);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
