import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick: xc:'#123456' xc:'#abcdef' +append -strip PNG24:-
const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVQI12MQMglbffY9AAdZAwSpAg/NAAAAAElFTkSuQmCC"), c => c.charCodeAt(0));

    it(`sync HSL TXT annotations preserve unrounded samples`, async () => {

        const args = ["in.png", "-colorspace", "HSL", "-depth", "16", "txt:-"];
        const stderr = "";
        const files = new Map([["in.png", png.slice()]]);
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stdout).toBe(
            "# ImageMagick pixel enumeration: 2,1,0,65535,hsl\n" +
            "0,0: (38229,42850,13364)  #9555A7623434  hsl(210,65.3846%,20.3922%)\n" +
            "1,0: (38229,44564,52685)  #9555AE14CDCD  hsl(210,68%,80.3922%)\n"
        );
    });
