import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda Tests/images/g4_orientation_7.tif
// SHA256 97219288f4766a6da02b8af86c6599074bbb7621834edecebdb8edcc015b812a
const input = Uint8Array.from(Buffer.from("SUkqAB4DAAD///////////////////////8gikV0RBQLDrDp3W6ybugsG8Lb+9Lf963//////vW/W9d629Kw8JYir2FDUMKDKHIouI/kCRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHRHWIiIiIiIiIiIiIiP/+P+QIGs8X///+IzuignK0i68X///r1kCBV+tYUrR//x///yYMqD///8Mui6Loui6LoIoeXRdF1iIiIiIiIdr2rUrR/+PIuiOpExKDNKFh7umnRHf04b1b1d9d+37///7+/v72lt/DsLYbFW/tXahoMKHGPyCKRXREFAsOsOndbrJu6Cwbwtv70t/3rf/////+9b9b13rb0rDwliKvYUNQwUGUOCiPkwZUH///4ZdF0XRdF0XQRQ8ui6LrEREREREQ7XtWpWj/8f///IFZDKEpBoAr3eDIg5Q5OHRL4PQST0u/9Lf/pLr////+vWt0vVbDUJYpK/pq1CtQUGCGP///IsiOoIQdBmlCw93TTojv6cN6t6u+u/b9///9/f397S2/h2FsNirf2rTUOGCg4x/IEDWeL////Ef///yLojqRMSgzShYe7pp0R39OG9W9XfXft+///+/v7+9pbfw7C2GxVv7V2oaDChxj+QIGs8X///+I/8gQFyOsQe973KwO3f3//pelSpSBoui6Loui6LojiEdF0XRdF1QiIiIiIiL//j87xEdEdYj//////8gQKv//neH//////8ocIjqIjABABABAAAAEDAAEAAABYAAAAAQEDAAEAAABOAgAAAgEDAAEAAAABAAAAAwEDAAEAAAAEAAAABgEDAAEAAAAAAAAACgEDAAEAAAABAAAAEQEEAAEAAAAIAAAAEgEDAAEAAAABAAAAFQEDAAEAAAABAAAAFgEDAAEAAABOAgAAFwEEAAEAAAA1AgAAGgEFAAEAAAAEAwAAGwEFAAEAAAAMAwAAHAEDAAEAAAABAAAAKAEDAAEAAAACAAAAMQECAAoAAAAUAwAAAAAAAGAAAAABAAAAYAAAAAEAAABJcmZhblZpZXcAEAAAAQMAAQAAAFgAAAABAQMAAQAAAE4CAAACAQMAAQAAAAEAAAADAQMAAQAAAAQAAAAGAQMAAQAAAAAAAAAKAQMAAQAAAAEAAAARAQQAAQAAAAgAAAASAQMAAQAAAAcAAAAVAQMAAQAAAAEAAAAWAQMAAQAAAE4CAAAXAQQAAQAAADUCAAAaAQUAAQAAAOQDAAAbAQUAAQAAAOwDAAAcAQMAAQAAAAEAAAAoAQMAAQAAAAIAAAAxAQIACgAAAPQDAAAAAAAAYAAAAAEAAABgAAAAAQAAAElyZmFuVmlldwA=", "base64"));
for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`writes the oriented real fax as Group4 (${mode})`, async () => {
    const files = new Map([["/in.tif", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.tif", input);
    const args = ["/in.tif", "-auto-orient", "-write", "/expected.png", "-compress", "Group4", "/out.tif"];
    const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.tif") : files.get("/out.tif")!;
    const expected = mode === "retained" ? await readFuseFile(filesystem, "/expected.png") : files.get("/expected.png")!;
    const image = decodeImage(bytes);
    expect([image.width, image.height, image.bitsPerSample, image.tiffCompression]).toEqual([590, 88, 1, 4]);
    expect(image.data).toEqual(decodeImage(expected).data);
  });
}
