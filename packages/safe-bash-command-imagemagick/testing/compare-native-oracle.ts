// Build-sensitive compare references use ImageMagick 7.1.2-35 on Linux,
// Q16 with HDRI (also documented by compare-phash.test.ts). Other builds
// must still run the fixed product/FUSE assertions, but not live equality.
export function isCompareNativeOracle(platform: string, status: number | null, version: string): boolean {
    return platform === "linux" && status === 0 &&
        version.startsWith("Version: ImageMagick 7.1.2-35 Q16-HDRI ");
}
