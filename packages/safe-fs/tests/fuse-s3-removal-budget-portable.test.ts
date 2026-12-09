import { vi } from "vitest";
import * as platform from "../src/platform/browser.js";

vi.doMock("#safe-fs-platform", () => platform);

await import("./fuse-s3-removal-budget.test.js");
