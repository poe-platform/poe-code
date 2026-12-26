# pdftoppm

Show users a PDF preview or give an image-processing step the pages it needs. `pdftoppm` renders selected pages into image files, so a workflow can create cover thumbnails, visual checks, or OCR inputs without opening a desktop PDF viewer.

Choose page ranges, output dimensions, and PNG, JPEG, TIFF, or portable bitmap output. The related `pdftocairo` command covers additional supported output routes. For PDF and PostScript, choose paper with `-paper A4` or `-paperw` / `-paperh`. Print output uses the CropBox by default; `-nocrop` selects the full page. Use `-expand` to enlarge smaller pages, `-noshrink` to keep oversized content at its original scale, and `-nocenter` to place content at the lower-left corner. Print crops (`-x` / `-y` / `-W` / `-H`) are in points regardless of raster resolution. EPS uses the source page size and rejects paper-size options. PostScript and EPS preserve paths, font outlines, and opaque image samples independently of DPI. Pages needing transparency or unsupported effects use a raster fallback; `-r`, `-rx`, and `-ry` control that fallback. Use `-level2` or `-level3` (the default) to select the PostScript language level. For PostScript and EPS, `-duplex` adds the DSC duplex instructions used by print spoolers.

```mermaid
flowchart LR
    Need["PDF awaiting preview or image analysis"] --> Action["pdftoppm: render the selected pages"]
    Action --> Result["Page images for viewing or OCR"]
```

| Task                       | Command                                                |
| -------------------------- | ------------------------------------------------------ |
| Render PNG pages           | `pdftoppm -png -r 150 report.pdf page`                 |
| Render just the first page | `pdftoppm -png -f 1 -l 1 -singlefile report.pdf cover` |
| Render progressive JPEG   | `pdftoppm -jpeg -jpegopt quality=90,progressive=y -singlefile report.pdf cover` |
| Render grayscale pages     | `pdftoppm -gray report.pdf page`                       |
| Keep transparency in TIFF  | `pdftocairo -tiff -transp -singlefile report.pdf cover` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdftoppmCommands } from "@poe-platform/safe-bash/commands/pdftoppm";

shell.use(pdftoppmCommands());
const result = await shell.exec("pdftoppm -png -r 150 report.pdf page");
console.log(result.stdout);
```

## Behavior and limits

Use `pdftoppm -freetype no` to omit ordinary font glyphs while retaining Type3 font programs and nontext content; `yes` is the default. Missing font-engine diagnostics respect `-q`. For `pdftocairo`, `-antialias none` disables smoothing, `fast` reduces vector sampling, and `subpixel` / `best` refine font coverage. `default`, `gray`, and `good` share the standard coverage policy. These are the portable PDF engine’s quality profiles; image-surface font coverage stays grayscale and is not pixel-identical to native Cairo font hinting.

Use `-displayprofile output.icc` and `-defaultgrayprofile`, `-defaultrgbprofile`, or `-defaultcmykprofile` to supply external profiles from the shell filesystem. RGB matrix/TRC and gray TRC profiles and CMYK lut16 input profiles use the shared PDF color engine; unsupported profiles fail before publication. `pdftocairo -png -icc output.icc` also embeds the profile in the PNG. `pdftoppm -overprint` simulates CMYK vector and text overprinting, respecting separate fill/stroke controls, OPM 0/1, and saved graphics state.

The plugin registers `pdftoppm` and `pdftocairo`. Input files and outputs belong to the shell filesystem. For `pdftocairo` PDF, PS, EPS, and SVG output, the output operand is the exact filename; no extension is added. Raster output operands remain prefixes. Set input, output and rendering limits for large documents; rendering support is the PDF engine’s supported profile, not a promise of complete Poppler parity.

Use `-jpegopt progressive=y` for progressive JPEG scans in either command; `progressive=n` (the default) keeps baseline output. Quality, color mode, and resolution apply to both formats. Add `optimize=y` to compute Huffman tables from the image without changing decoded samples; `optimize=n` keeps the default tables. Optimized output uses temporary filesystem storage for its pixel passes. JPEG options are case-sensitive: `quality` accepts integers from 0 to 100, and `progressive` / `optimize` accept `y` or `n` (`optimise` is also accepted). Like Poppler, invalid options print a diagnostic: `pdftocairo` exits with status 99 before reading input or changing output, while `pdftoppm` continues rendering with options parsed up to the error. These diagnostics remain visible with `-q`.

Use `-f` / `-l` to select pages, `-scale-to` to constrain dimensions, and `-singlefile` to omit the page suffix. For both `pdftoppm` and raster `pdftocairo`, `-singlefile` without `-l` (or with a nonpositive `-l`) defaults the last page to the requested first page. If `-e` / `-o` excludes that page, the command returns status 99 without writing output; existing destinations and the input remain unchanged. The same error applies to any effective one-page range excluded by parity. With an explicit wider range, such as `-f 1 -l 3 -singlefile -e`, `pdftocairo` renders the first matching page (page 2 here). `pdftoppm` still considers only the requested first page, returning success without writing an image when that page is excluded. A configured filesystem supplies scratch and output storage. Memory-backed storage still holds those files in RAM. Image caches inherit SafeFS’s storage-cache budget and spill through the filesystem. Exhausted filesystem space returns status 1; failed publication preserves an existing destination.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
