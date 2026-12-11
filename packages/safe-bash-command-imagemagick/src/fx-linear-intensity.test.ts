import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI reference output.
const cases = [
    { name: "linear RGB default", options: ["-colorspace", "RGB"], text: "0.42245" },
    { name: "linear gray default", options: ["-colorspace", "LinearGray"], text: "0.456917" },
    { name: "explicit linear luminance", options: ["-colorspace", "RGB", "-intensity", "Rec709Luminance"], text: "0.176308" },
    { name: "sRGB default", options: [], text: "0.42245" },
].flatMap(fixture => [
    ...["intensity", "p{0,0}.intensity"].map(expression => ({
        ...fixture, name: `${fixture.name}: ${expression}`, input: ["xc:#a653b580"],
        options: [...fixture.options, "-format", `%[fx:${expression}]`, "info:"], hex: undefined,
    })),
    ...(fixture.name === "linear RGB default" ? [{
        name: "linear RGB FX pixels", input: ["xc:#a653b580"], text: undefined,
        options: [...fixture.options, "-fx", "intensity", "-channel", "R", "-separate", "-depth", "16", "-endian", "MSB", "gray:-"], hex: "6c25",
    }] : []),
]);

    it.each(cases)(`sync: $name`, async fixture => {

        const files = new Map<string, Uint8Array>();
        const args = [...fixture.input, ...fixture.options];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result, stderr || (typeof result.stderr === "string" ? result.stderr : "")).toMatchObject({ exitCode: 0 });
        const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : typeof result.stdout === "string" ? result.stdout : "");
        expect(output.toString(fixture.hex === undefined ? "utf8" : "hex")).toBe(fixture.hex ?? fixture.text);
    });
