import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/emboss-channels.png", import.meta.url));
// ImageMagick 7.1.2-35 Q16-HDRI: input -channel CHANNEL -emboss 2x1 +channel -depth 8 rgba:-.
const cases = [
    {
        "channel": "R",
        "expected": "002e557c7bcaf11800668db400022950bba2c9f0003f668d00dc032a2479a0c7ff1e456c8dbce30a405a81a8dbf81f469fa2c9f00041688f52e0072e6d7fa6cd002e557c32cef51c006e95bc000e355c1bc2e9102e638ab100042b52cda5ccf3095e85ac0000274ec8a2c9f000446b9212022950ada5ccf300486f9600eb1239d1aed5fc005279a000f61d44899ac1e8006289b0ff072e5596acd3fa0051789fff1e456ca8c4eb12006a91b80010375e4de209307289b0d7ff30577ed6d7fe25a4aed5fc29567da400fe254c9ba6cdf46482a9d0002b527957d4fb22377da4cb205e85acff082f56c4b2d900445c83aa0042699005ed143b6998bfe617436a91002e557c00da01289286add400325980ff22497000cff61db67ca3ca00295077001e456c00ccf31ab27aa1c800284f76ff22497000d1f81f3b80a7ce002f567d002e557c00de052c498eb5dc0e3e658c0042699000f31a4160a4cbf200557ca3005e85ac0010375e80c2e9105b749bc27682a9d0ff355c8300e80f36849bc2e9bfaed5fc006289b000163d64"
    },
    {
        "channel": "A",
        "expected": "072e55ffa3caf1003f668d72db0229007ba2c9ff183f6656b5dc03005279a0fff71e453795bce300335a81ffd1f81f277ba2c9ff1a416818b9e00700587fa6ff072e5510a7cef500476e95ffe70e35009bc2e9003c638affdd042b007ea5ccff375e85ffd90027007ba2c9ff1d446bffdb0229007ea5ccff21486fffc4eb120087aed5ff2b52795ecff61d00739ac1ff3b62893fe0072e1485acd3ff2a517808f71e451f9dc4eb00436a910ce9103700bbe209006289b06609305700b0d7fe0087aed5ff2f567d47d7fe25007fa6cdff5b82a962042b522fadd4fb00567da44e375e8552e1082f238bb2d900355c83ff1b426943c6ed14007198bfff1c436aff072e553bb3da01005f86adff0b3259fffb224933a8cff600557ca3ff022950fff71e4500a5ccf300537aa1ff01284ffffb224904aad1f8005980a7ff082f56ff072e554bb7de0500678eb5ff173e65ff1b42695accf31a007da4cbff2e557c6a375e852be91037009bc2e9004d749bff5b82a96e0e355c00c1e80f00749bc2ff87aed5ff3b62891bef163d00"
    },
    {
        "channel": "RGB",
        "expected": "00002e7c7b731f18003937b400ffff50bba9b8f00000068d0020842a24887bc7ff00006c8d36340a405d59a8dbff00469fc6fff00000008f5268a92e6d9e90cd0000007c3244471c00938abc00ffff5c1b3d3a102e5375b100ffff52cdd0fff3092f6fac00ffff4ec8cdfff0004b4d9212ffff50adc9fff3005656960000ff39d1fffffc000003a00000ff4489b4ace8001216b0ff00005596beb2fa0000009fff00006ca8976212000000b800ffff5e4d65a030727a6cd7ffffff7ed6000025a49a8dfc294f50a40000ff4c9b9093f4647765d0000b127957000022375a53cb20484aacff000056c47e720044615caa00000c900528ff3b69c2bbe6174144910000007c0000ff28928c7ed4002b2b80ff000070001d251db6a59dca00003d7700ffff6c00161c1ab2a297c800004176ff0000700019221f3bac9ace0024287d0000007c000e872c49b0a3dc0e32318c000019900000ff4160b7aff2006c5fa300070fac00ffff5e800409105b6f68c2768178d0ffffff83000081368485a6e9bfbbb5fc000000b000ffff64"
    },
    {
        "channel": "RGBA",
        "expected": "00002eff7b731f000039377200ffff00bba9b8ff000006560020840024887bffff0000378d363400405d59ffdbff00279fc6ffff000000185268a9006d9e90ff000000103244470000938aff00ffff001b3d3a002e5375ff00ffff00cdd0ffff092f6fff00ffff00c8cdffff004b4dff12ffff00adc9ffff005656ff0000ff00d1ffffff0000035e0000ff0089b4acff0012163fff00001496beb2ff00000008ff00001fa89762000000000c00ffff004d65a000727a6c66ffffff00d6000000a49a8dff294f50470000ff009b9093ff64776562000b122f57000000375a534e20484a52ff000023c47e720044615cff00000c430528ff0069c2bbff174144ff0000003b0000ff00928c7eff002b2bffff000033001d2500b6a59dff00003dff00ffff0000161c00b2a297ff000041ffff000004001922003bac9aff002428ff0000004b000e870049b0a3ff0e3231ff0000195a0000ff0060b7afff006c5f6a00070f2b00ffff00800409005b6f68ff7681786effffff00000081008485a6ffbfbbb5ff0000001b00ffff00"
    },
    {
        "channel": "RG",
        "expected": "0000557c7b73f11800398db400ff2950bba9c9f00000668d0020032a2488a0c7ff00456c8d36e30a405d81a8dbff1f469fc6c9f00000688f5268072e6d9ea6cd0000557c3244f51c009395bc00ff355c1b3de9102e538ab100ff2b52cdd0ccf3092f85ac00ff274ec8cdc9f0004b6b9212ff2950adc9ccf300566f9600001239d1ffd5fc000079a000001d4489b4c1e8001289b0ff002e5596bed3fa0000789fff00456ca897eb12000091b800ff375e4d650930727ab0d7ffff577ed600fe25a49ad5fc294f7da40000254c9b90cdf46477a9d0000b52795700fb22375aa4cb204885acff002f56c47ed900446183aa000069900528143b69c2bfe617416a910000557c00000128928cadd4002b5980ff004970001df61db6a5a3ca0000507700ff456c0016f31ab2a2a1c800004f76ff0049700019f81f3baca7ce0024567d0000557c000e052c49b0b5dc0e32658c0000699000001a4160b7cbf2006c7ca3000785ac00ff375e8004e9105b6f9bc27681a9d0ffff5c8300000f368485c2e9bfbbd5fc000089b000ff3d64"
    },
    {
        "channel": "default",
        "expected": "000065ff65774b0000416ced00ffff0097beedff000028c60028c600288cb0ffff00008877416500326581ffedff007788dfffff0000005a416ce60065b7dfff000000442b4f7300009ec6ff00ffff00284b7300285aa9ff00ffff00c9edffff072fa5ff00ffff00c6e6ffff005677ff0bffff0088e2ffff005d7eff0000ff00dfffffff000000cd0000ff0073cdedff000b399aff00005377d7edff00000019ff00006c88ac97000000002800ffff004165df006588a5dbffffff00ed00000088acdbff285a77a50000ff007a9adfff5d859ed70007327e480000002f657ab4285377c2ff000073a588a900326581ff000032a2002bff0065d7edff1d4f73ff000000970000ff007797beff002f65ffff00008500284f0097bedfff000073ff00ffff000019440093bbdfff000073ffff00000e00284f0032c2dfff00285aff000000ac000bc60041c6e6ff0b3265ff000041c60000ff004fcdedff006f8cdf0007327e00ffff0065072f004b73a5ff6588ace2ffffff000000c2006f8ce6ffa2d7edff0000005a00ffff00"
    },
    {
        "channel": "reset",
        "expected": "000065ff65774b0000416ced00ffff0097beedff000028c60028c600288cb0ffff00008877416500326581ffedff007788dfffff0000005a416ce60065b7dfff000000442b4f7300009ec6ff00ffff00284b7300285aa9ff00ffff00c9edffff072fa5ff00ffff00c6e6ffff005677ff0bffff0088e2ffff005d7eff0000ff00dfffffff000000cd0000ff0073cdedff000b399aff00005377d7edff00000019ff00006c88ac97000000002800ffff004165df006588a5dbffffff00ed00000088acdbff285a77a50000ff007a9adfff5d859ed70007327e480000002f657ab4285377c2ff000073a588a900326581ff000032a2002bff0065d7edff1d4f73ff000000970000ff007797beff002f65ffff00008500284f0097bedfff000073ff00ffff000019440093bbdfff000073ffff00000e00284f0032c2dfff00285aff000000ac000bc60041c6e6ff0b3265ff000041c60000ff004fcdedff006f8cdf0007327e00ffff0065072f004b73a5ff6588ace2ffffff000000c2006f8ce6ffa2d7edff0000005a00ffff00"
    }
];

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const { channel, expected } of cases)
it(`matches native emboss with ${channel} channels (${mode})`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/in.png", input]]);
    await writeFuseFile(fs, "/in.png", input);
    const settings = channel === "default" ? [] : channel === "reset" ? ["-channel", "R", "+channel"] : ["-channel", channel];
    // Reset after emboss to verify retained execution captures the operation's selection.
    const args = ["/in.png", ...settings, "-emboss", "2x1", "+channel", "PNG32:/out.png"];
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write() {} },
    }) : mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0 });
    const output = decodeImage(mode === "buffered" || mode === "sync" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png"));
    expect([output.width, output.height]).toEqual([11, 9]);
    expect(Buffer.from(output.data).toString("hex")).toBe(expected);
});
