import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { decodeNetpbmToStorage } from "./codecs/netpbm-storage.js";
import { decodePfmToStorage } from "./codecs/pfm-storage.js";
import { encodeStoredImage } from "./image-encode.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output for this 3x2 RGBA PAM.
const pam = Buffer.from("50370a574944544820330a48454947485420320a444550544820340a4d415856414c203235350a5455504c54595045205247425f414c5048410a454e444844520a2040600060402080ff0000ff204060ff6040208000ff0000", "hex");
const fixtures: { name: string; inputHex?: string; rawDefines: Record<string, string>; hex: string }[] = [
    {
        "name": "quantum-scale1",
        "rawDefines": {
            "quantum:scale": "1"
        },
        "hex": "50460a3320320a312e300a460080004680800046c0c00046c0c000468080004600800000000000477fff0000000000460080004680800046c0c00046c0c0004680800046008000477fff000000000000000000"
    },
    {
        "name": "quantum-scale2",
        "rawDefines": {
            "quantum:scale": "2"
        },
        "hex": "50460a3320320a312e300a45808000460080004640c0004640c00046008000458080000000000046ffff000000000045808000460080004640c0004640c000460080004580800046ffff000000000000000000"
    },
    {
        "name": "quantum-scale65535",
        "rawDefines": {
            "quantum:scale": "65535"
        },
        "hex": "50460a3320320a312e300a3e0080813e8080813ec0c0c13ec0c0c13e8080813e008081000000003f800000000000003e0080813e8080813ec0c0c13ec0c0c13e8080813e0080813f8000000000000000000000"
    },
    {
        "name": "quantum-range",
        "rawDefines": {
            "quantum:minimum": "-1",
            "quantum:maximum": "1"
        },
        "hex": "50460a3320320a312e300abf3fbfc0befefeffbe7cfcfdbe7cfcfdbefefeffbf3fbfc0bf8000003f800000bf800000bf3fbfc0befefeffbe7cfcfdbe7cfcfdbefefeffbf3fbfc03f800000bf800000bf800000"
    },
    {
        "name": "quantum-min",
        "rawDefines": {
            "quantum:minimum": "10"
        },
        "hex": "50460a3320320a312e300a410dedee40f7b7b840d3939440d3939440f7b7b8410dedee412000003f80000041200000410dedee40f7b7b840d3939440d3939440f7b7b8410dedee3f8000004120000041200000"
    },
    {
        "name": "quantum-max",
        "rawDefines": {
            "quantum:maximum": "2"
        },
        "hex": "50460a3320320a312e300a3e8080813f0080813f40c0c13f40c0c13f0080813e8080810000000040000000000000003e8080813f0080813f40c0c13f40c0c13f0080813e808081400000000000000000000000"
    },
    {
        "name": "default",
        "rawDefines": {},
        "hex": "50460a3320320a312e300a3e0080813e8080813ec0c0c13ec0c0c13e8080813e008081000000003f800000000000003e0080813e8080813ec0c0c13ec0c0c13e8080813e0080813f8000000000000000000000"
    },
    // Additional edge controls recorded with ImageMagick 7.1.2-36 Q16-HDRI.
    {"name": "scale override", "rawDefines": {"quantum:minimum": "-1", "quantum:maximum": "1", "quantum:scale": "2"}, "hex": "50460a3320320a312e300a4580780046007c004640bc004640bc0046007c0045807800bf80000046fffd00bf8000004580780046007c004640bc004640bc0046007c004580780046fffd00bf800000bf800000"},
    {"name": "zero scale", "rawDefines": {"quantum:scale": "0"}, "hex": "50460a3320320a312e300a460080004680800046c0c00046c0c000468080004600800000000000477fff0000000000460080004680800046c0c00046c0c0004680800046008000477fff000000000000000000"},
    {"name": "negative scale", "rawDefines": {"quantum:scale": "-2"}, "hex": "50460a3320320a312e300ac5808000c6008000c640c000c640c000c6008000c580800000000000c6ffff0000000000c5808000c6008000c640c000c640c000c6008000c5808000c6ffff000000000000000000"},
    {"name": "equal range", "rawDefines": {"quantum:minimum": "2", "quantum:maximum": "2"}, "hex": "50460a3320320a312e300a3e8080813f0080813f40c0c13f40c0c13f0080813e8080810000000040000000000000003e8080813f0080813f40c0c13f40c0c13f0080813e808081400000000000000000000000"},
    {"name": "zero range", "rawDefines": {"quantum:minimum": "0", "quantum:maximum": "0"}, "hex": "50460a3320320a312e300a460080004680800046c0c00046c0c000468080004600800000000000477fff0000000000460080004680800046c0c00046c0c0004680800046008000477fff000000000000000000"},
    {"name": "gray16", "inputHex": "50350a3120320a36353533350a3039d431", "rawDefines": {"quantum:minimum": "-1", "quantum:maximum": "1"}, "hex": "50660a3120320a312e300a3f2863a8bf1f8da0"},
    {"name": "gray float", "inputHex": "50660a3120320a312e300abe8000003fc00000", "rawDefines": {"quantum:minimum": "-1", "quantum:maximum": "1"}, "hex": "50660a3120320a312e300abfc0000040000000"}
];

for (const retained of [false, true]) {
    it.each(fixtures)(`writes $name PFM samples, retained=${retained}`, async ({ rawDefines, hex, inputHex }) => {
        const input = inputHex ? Buffer.from(inputHex, "hex") : pam;
        const options = { format: "pfm" as const, rawDefines };
        if (!retained) {
            expect(Buffer.from(encodeImage(decodeImage(input), options).data).toString("hex")).toBe(hex);
            return;
        }
        const memory = new Uint8Array(4096);
        let end = 0;
        const storage = {
            allocate(length: number) { const position = end; end += length; return position; },
            async write(position: number, bytes: Uint8Array) { memory.set(bytes, position); },
            async read(position: number, length: number) { return memory.slice(position, position + length); }
        };
        const signal = new AbortController().signal;
        const decodeStored = input[1] === 102 ? decodePfmToStorage : decodeNetpbmToStorage;
        const image = await decodeStored({ size: input.length, async read(position, length) { return input.subarray(position, position + length); } }, storage, signal);
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeStoredImage(image, storage, signal, options)) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString("hex")).toBe(hex);
    });
}
