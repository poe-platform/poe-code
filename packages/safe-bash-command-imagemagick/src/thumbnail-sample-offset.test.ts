import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runConvertCli, runMagickCli } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P7\nWIDTH 37\nHEIGHT 29\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
    Buffer.from(Array.from({ length: 37 * 29 }, (_, i) => {
        const x = i % 37, y = Math.floor(i / 37);
        return [(37 * x + 19 * y) % 256, (71 * y + 11 * x) % 256, (7 * x * y) % 256, [0, 64, 128, 255][(x + y) % 4]!];
    }).flat())
]);

// Recorded independently with ImageMagick 7.1.2-35 and -38 Q16-HDRI.
// The last three geometries bypass the preliminary sampling pass.
const cases = [
    {
        "geometry": "3x2!",
        "hex": "697f49747e8b887098976e6c895953686e986970836c7a77"
    },
    {
        "geometry": "7x5!",
        "hex": "74662e7490966f8175b57f817e72897f854666807a86a38289b7b67b967e5a6b65657f64878c6f6585a6856789848f6589508f647b727d6b65a06b7584918c69913d916b8e8b776868b1766b76856d6b7d40826398836370778194716e7461717c786f71888c73707b888b718174767160a16d6b7c858a72776b6a71927378748c8e9b718aa9947086719579"
    },
    {
        "geometry": "9x7!",
        "hex": "67730d6e916c3f708689666f7c84787170825a6f6b956a708b706c7092807d709390ad6f968840705978ac7091796f70778c9770818780709b8073706a7d8d707a8d71706385b4708f8561718a88736f747362708a7a6f6f7f90756f8f7d76708c868a706f7383708e7f79705e7c766f83838970848f79709581b16f827b7070647a6c707a818f707a786f6f808f8571a5795f708293877079797970627867706f82767098797670737870709976997055788370867e69708c8772707a777870888877707c786d6f77736b707b8282707a8a7470a288906f4d8a6b6f7f748d70667d887091708f7093777c717b857f70937da5706e81976f8b788371"
    },
    {
        "geometry": "10x8!",
        "hex": "6473106eb75e346e6c7f637189806c6f7a856972739f40767d897d6f756b726e93748270968bab7195763b6e387ab56a907388707f92836e9ea198754a934e7c9752846e548bac6dad804c6b5182c2719d905e706c9283718a7e6d70658362707c77747087657b6e979e7570a27c9970508577718d8f806f57737171b97f8c7081805c6fad81a9706c92966e848b566d607f8b7080757a705f92706fa4737e706a6a606e85a1997463887673908da2709c9a7f6d83726d6d7b6072714c7f746f916e85764f969672b58555706d7170708387806f5580607079786d705b747e6f9f847d707f738370b169857068877b6f6d7e836e7ca28d679a9885708963716e82747d758272847e5f7d486f9b93906c4cba726ab17595724391706ea9708b6f4d6e8b719c618b6f738c7a72b77976757992846f857ca56f637595708c6c8c70"
    },
    {
        "geometry": "2x19!",
        "hex": "717a126e857f436f7d8265728589af6e87757e6e797a987285907b6f7e82826e7e767772828784707b836c6d847f827184876a727f87816d8880707084778572838d956e8086826f7f767e72767e756f7c85786e72827d7281848b707a7b796d7e816b7181787b717e83686d828484717e7669727b737c6d8383776f7e8b76727b78816f817e766e75827d728479916f7376896d8983a372"
    }
];

for (const backend of ["map", "stored"] as const) {
    it.each(cases)(`${backend}: honors sample:offset during $geometry thumbnail reduction`, async ({ geometry, hex }) => {
        const args = ["/in.pam", "-define", "sample:offset=0x100", "-thumbnail", geometry, "-depth", "8", "rgba:/out.raw"];
        if (backend === "map") {
            const files = new Map([["/in.pam", input]]);
            const result = await runConvertCli(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(hex);
        } else {
            const fs = createMemoryFuseFileSystem();
            let live = 0, peak = 0;
            try {
                await writeFuseFile(fs, "/in.pam", input);
                const result = await runMagickCli(args, { filesystem: fs, cwd: "/", memoryBudget: {
                    reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; }
                } });
                expect(result.exitCode, result.stderr).toBe(0);
                expect(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex")).toBe(hex);
                expect(peak).toBeGreaterThan(0);
                expect(live).toBe(0);
            } finally { await fs.destroy(); }
        }
    });
}
