# Safe Bash for Rust

Give a Rust application or agent a shell workflow over files you supply. A script can search, transform, and combine those files through registered commands, saving the application from implementing a separate operation for every multi-step task.

The shell runs in-process without starting host Bash. Choose the filesystem, execution budgets, and tool integrations, then capture output and status through the Rust API.

```mermaid
flowchart LR
    A["Shell script and explicit filesystem"]
    B["Rust shell and command backend"]
    C["Output, exit status, and file changes"]
    A --> B --> C
```

| Need                       | API                                    |
| -------------------------- | -------------------------------------- |
| Start with in-memory files | `Shell::with_memory_fs()`              |
| Supply a backend           | `Shell::new(fs, options)`              |
| Run a script               | `exec`, `exec_with_options`            |
| Cancel or stream a run     | `exec_cancellable`, `exec_with_stream` |
| Bound work                 | `ShellLimits`, `set_limits`            |
| Connect Poe Agent          | `PoeAgentShellHost`                    |

## Use it

In a Rust project that includes the workspace crate:

```rust
use safe_bash_rust::Shell;

fn main() -> Result<(), String> {
    let (mut shell, _files) = Shell::with_memory_fs();
    let output = shell.exec("printf 'Hello, %s!\n' reader")?;
    print!("{}", output.stdout);
    assert_eq!(output.exit_code, 0);
    Ok(())
}
```

`ShellOptions` sets the working directory, environment, and backend mode. Execution results include stdout, stderr, exit code, working directory, and whether a TypeScript bridge was used.

Native `xan sample 100 input.csv -o sample.csv` selects a uniform sample without replacement, preserving headers by default. Use `-n` to include the first row in the population and `-d` for a custom input delimiter. Input and output stay in the supplied filesystem and obey execution budgets. This bounded profile supports uniform sampling; seeded, weighted and grouped modes are unsupported.

## Behavior and limits

Native `xan explode colors input.csv` splits pipe-separated cells into rows. Use `--sep TEXT` for another separator, select multiple aligned columns, or use `--pad` for unequal split lengths. `--keep`, `--rename`, `--singularize`, and `--drop-empty` control retained columns, headers, and empty rows. `-n` accepts headerless input, `-d` sets the input delimiter, and `-o` writes through the supplied filesystem. Invalid selections, mismatched row widths, and input, memory, work, or output limits fail before replacing output files. Expression-based splitting is outside this bounded profile.

Native `xan pivot input.csv` turns `name`/`value` rows into columns, retaining other columns as group keys. Use `xan pivot year 'sum(population)' -g country input.csv` for an explicit pivot and grouping. `pivot-wider` is an alias. The bounded aggregate profile supports one `first`, `last`, `count`, `sum`, `mean`, `min`, or `max` call with a column name (or `col(INDEX)`); `count()` counts rows. Groups and pivot columns retain encounter order, and missing cells are empty. `--column-sep` joins multiple pivot columns; `-n`, `-d`, and `-o` control headers, input delimiter, and virtual-file output. Invalid columns, overlapping grouping/aggregation selections, inconsistent row widths, and exceeded budgets fail before replacing output.

Native `xan fill input.csv` fills empty cells with the last nonempty value in each column. Use `-s COLUMNS` to select columns or `-v VALUE` to fill with a constant. Headers are preserved; `-n` accepts headerless input, `-d` chooses the input delimiter, and `-o` writes through the supplied filesystem. Row widths, work, memory, input, and output limits are checked before output-file writes.

Native `xq -x '{out: .root}' input.xml` writes filtered objects as XML. `--xml-output` also selects XML output; repeated elements, attributes, text escaping, and two-space indentation are preserved. Use `xq -x --xml-root result '.root.item' input.xml` to wrap a selected value in a named element; arrays repeat that element. Input files and redirected output use the supplied filesystem, and serialization shares the shell's work, memory, and output limits.

Native `yq 'format_datetime("2006-01-02")'` formats RFC3339 timestamps and calendar dates using Go time layouts. It preserves the input timezone offset, supports fractional seconds up to nanoseconds, and rejects invalid dates. Formatting shares the shell's work and memory limits.

Native `qrencode --rle -t SVG -o code.svg "Hello"` combines adjacent dark modules in each row into one rectangle, producing a smaller SVG with the same QR matrix. Combine it with `--svg-path` to merge horizontal path strokes instead. SVG output preserves quiet zones, physical dimensions from size and DPI, foreground/background colors, and transparency. File output uses the supplied filesystem and respects output limits.

Native `qrencode -t XPM -m 1 'HELLO 123'` writes XPM pixels to stdout; `-o code.xpm` writes to the supplied filesystem. Module size, margins, RGB colors, Micro QR, and numbered structured output follow libqrencode 4.1.1, including its row terminators and ignored alpha values. Scaled output respects memory and output-byte limits before writing files.

Native `qrencode -t SVG --svg-path 'https://example.org'` draws the QR modules in a single stroked path. Without `--svg-path`, SVG uses individual rectangles. Both preserve libqrencode 4.1.1 colors, transparency, quiet zones, and physical size from module size and DPI; stdout and file output respect memory and output-byte limits.

Native `xmllint --relaxng schema.rng --noout input.xml` validates Relax NG schemas, including grammar definitions, datatypes, and relative schema references, through the supplied filesystem. It returns 0 for valid XML, 3 for invalid XML, and 5 for schema errors. The native libxml2 validator shares execution, memory, input, and output limits and cannot read host files or access the network.

Native `xmllint --xinclude` expands local UTF-8 XML and text through the supplied filesystem before XPath, formatting, or `--noout` validation. Relative includes use the document location (the working directory for stdin) and `xml:base`; nested includes and missing-resource fallbacks share execution and input budgets. Cycles fail. Network and `file:` URLs, XPointer selection, and other text encodings are unsupported.

Native `xmllint --schema schema.xsd --noout document.xml` validates XML Schema with the bundled libxml2 interpreter, returning 0 for valid documents, 3 for invalid documents, and 5 for schema compilation errors. Schema includes and imports read only the supplied filesystem; no host files, network, or TypeScript bridge are used. Validation shares the shell input, output, memory, work, and cancellation budgets, with guest memory capped at 32 MiB.

Native `xmllint --valid --noout document.xml` validates against the document’s DTD using the sandboxed libxml2 runtime: valid documents return 0 and validity errors return 3. External DTDs resolve only through authorized virtual files, with the same input, memory, work and cancellation budgets as schema validation.

Native `xmllint --c14n11 document.xml` canonicalizes a complete XML document with comments, sorted namespaces and attributes, and expanded empty elements. C14N 1.1 omits empty `xml:base` attributes while preserving nonempty bases and each element's own `xml:id`. Use `-` for stdin or `-o output.xml` to save into the supplied filesystem. The existing XML input restrictions and execution budgets apply; `--xpath` selects ordinary XPath output rather than canonicalizing a document subset.

Native `ffmpeg -i video.mkv -pix_fmt rgb24 -f rawvideo -` decodes limited-range 8-bit YUV420 AV1 pictures with BT.601 or unspecified color metadata in Rust. Matroska timestamps, frame selection, seeking, and filters use the existing video pipeline. Decoding uses a single thread with bounded picture dimensions and packet storage; malformed or unsupported pictures fail without replacing output. This native decoder does not cover every AV1 profile or the WebAssembly backend.

Native `ffmpeg -i video.mp4 -pix_fmt rgb24 -f rawvideo -` decodes progressive 8-bit 4:2:0 H.264 Baseline I/P pictures in Rust, including compressed intra blocks, motion prediction, and deblocking. MP4 frame timing, seeking, filters, and shell budgets apply without host codecs or a TypeScript bridge. Decoder reference pictures and packet buffers are bounded before decoding. B pictures, interlaced video, multiple slices per picture, and in-band parameter changes are outside this profile.

Native-only `ruby` runs the bundled Ruby 4.0 WASI interpreter with `-e`, virtual script files, or stdin (`ruby -`). For example, `ruby -e 'puts (0...10000).sum'` prints `49995000`. Ruby reads and writes the supplied Fuse filesystem, receives exported shell variables, and loads its bundled standard/default libraries from a read-only mount. Optional gem bundles, interactive sessions, subprocesses, and sockets are outside this profile. Fuel checkpoints enforce cancellation, deadlines, and the shell iteration budget. Guest memory shares the shell budget and is capped at 256 MiB; output is capped at 1 MiB, file transfers and growth at 32 MiB, descriptors at 256, and execution at 30 seconds. Tighter shell limits still apply.

Native `zcmp` and `zdiff` compare gzip-compressed or plain inputs using the native `cmp` and `diff` options. With one archive, they compare its decoded bytes with the raw file obtained by removing the compressed suffix. Both run in Rust and WebAssembly, share input and decoded-memory budgets, and return 0 for equal content, 1 for differences, and 2 for invalid inputs. `zdiff` compares files; directory comparison options are unsupported.

Use `enable -n echo` to disable a shell builtin and resolve that name through the virtual PATH; `enable echo` restores it. `enable -n`, `-a`, `-p`, and `-s` list disabled, all, reusable, and special builtins. Disabled builtins are also unavailable through `builtin`. The setting persists in the shell, is inherited independently by subshells, and resets in newly started shells. Dynamic builtin loading is unsupported.

Native `unrtf --text --inline --quiet document.rtf` extracts plain text with the bundled GNU personality, omitting its document separator and translation comment. `--inline` selects this personality automatically for text output; an explicit `--profile=standards-strict` rejects it. Strict RTF parsing and shell budgets apply, field instructions remain inert, and host personality files are unavailable.

On native hosts, `BackendMode::NativeOnly` runs `python` and `python3` with the bundled CPython 3.12 WASI interpreter: `python -c 'print(sum(range(10000)))'`, script files, and stdin all work without a TypeScript bridge. Python sees the supplied Fuse filesystem and exported shell environment. Its frozen standard library is included; third-party wheels, interactive mode, guest subprocesses, and sockets are outside this profile. Fuel checkpoints enforce cancellation, the shell deadline, and the iteration budget even in CPU-only loops. Guest memory shares the shell memory budget (also capped at 256 MiB); output is capped at 1 MiB, file growth and writes at 32 MiB, open descriptors at 256, and execution at 30 seconds. Tighter shell limits still apply.

Native `colrm 2 4` removes inclusive display columns from stdin, turning `abcdef` into `aef`. Tabs, backspaces, and wide or combining characters use the portable Unicode width profile regardless of locale. With no operands, `colrm` passes arbitrary bytes through unchanged; column removal rejects malformed UTF-8 after preserving valid preceding output. Input, output, work, and cancellation limits apply.

`fc-scan --format '%{family}\n%{style}\n' font.ttf` reads TrueType family and style names from explicitly supplied files in native and WebAssembly execution. This profile requires `--format` (or `-f`), uses English names when available, and supports literal text, escaped newlines, and `%%`. Unreadable or malformed fonts are skipped silently; the command returns 1 if none can be scanned. Input, memory, output, work, filesystem, and cancellation limits apply.

Native `zgrep`, `zegrep`, and `zfgrep` search gzip-compressed or plain files and stdin. `zegrep` uses extended regular expressions and `zfgrep` matches fixed strings; both share `zgrep` flags, diagnostics, binary handling, cancellation, and input and decoded-memory budgets in Rust and WebAssembly.

Native `zless` and `zmore` read gzip-compressed or plain files and stdin without a TypeScript companion. They preserve binary bytes in noninteractive output and share the shell's input and decoded-memory budgets. `zless` accepts the native `less` options; `zmore` treats operands literally, searches `.gz`, `.z`, and `.Z` suffixes for missing filenames, and prints headings for multiple files. Damaged gzip trailers retain decoded output and the pager's status, with diagnostics on stderr for `zless` and in the output for `zmore`.

Native `sox -t s16 -r 8000 -c 1 input.raw -t wav output.wav` decodes signed 16-bit little-endian PCM with required rate and channel options. Input reads are bounded; incomplete samples or channel frames are rejected before writing output. The decoded audio supports the same effects as WAV input. `sox input.wav -t raw output.raw` writes headerless little-endian PCM, preserving the input precision, encoding, channel count, and sample rate unless overridden with `-b`, `-e`, `-c`, or `-r`. Use `-t raw -` for binary stdout. Output and working-memory limits and cancellation apply before publishing the raw bytes.

Native `node` embeds the pinned QuickJS-NG engine and shares the Node command's JavaScript shims and module resolver. Use `node -e`, stdin, or a virtual script file for JavaScript processing; `fs` reads and writes the shell's Fuse filesystem. Native and WebAssembly execution use the shell's cancellation, memory, source, output, and operation budgets, without a host Node process or a TypeScript shell companion.

Native `git` runs the Rust Git engine over the supplied Fuse filesystem. Hash files without a repository with `git hash-object`, or use `init`, `add`, `commit`, `status`, and the engine’s other local operations to manage repository history. File access, object expansion, and Git work share the shell’s execution budgets. Network requests are unavailable; no host Git executable or TypeScript bridge is used.

Native `magick -set key value` assigns an image property and `+set key` removes it from the current images. PNG output retains text properties, including comments and labels, through later image operations. Read them with `identify -format '%[comment]' image.png` or `magick image.png -format '%[comment]' info:`.

Native and WebAssembly `jpegtran -copy all -rotate 90 -perfect -outfile rotated.jpg source.jpg` rotate baseline JPEG coefficients without decoding pixels or losing quantization data. Use `-trim` to remove incomplete bottom MCU rows; `-perfect` rejects them. `-copy all` retains APP/COM metadata, including EXIF Orientation and thumbnails unchanged; `-copy none` keeps only Adobe color interpretation. Input, coefficient memory, output, work, and cancellation limits apply. Publication is atomic and conditional: unsupported formats, options, filesystems, and concurrent destination changes fail without overwriting the destination.

Native `date -d` and `date -f` resolve local calendar dates using the `TZ` offset at the requested date. Times skipped by a daylight-saving transition are rejected; repeated times select their first occurrence. An explicit numeric offset selects that instant directly.

Native `ffmpeg -i input.mp4 -pix_fmt rgb24 -f rawvideo -` decodes 8-bit 4:2:0 HEVC video in MP4, including interframes and B-frame presentation order. Seeks preserve the movie timeline; decoder state, frame reordering and work are bounded by the memory budget.

Native `ffmpeg -i input.webm -pix_fmt rgb24 -f rawvideo -` decodes VP8 and 8-bit YUV420 VP9 keyframes and interframes in WebM without a host codec or TypeScript bridge. Frame timing and seeks are preserved; decoder buffers and work are bounded by the memory budget. Native `ffmpeg` decodes MP3 (MPEG audio layer III), FLAC, AAC Main, multichannel AAC-LC, and HE-AAC/SBR to PCM without host codecs. The existing mono/stereo AAC-LC path remains available for small memory budgets; the extended AAC decoder reserves 50 MiB for its maximum codec state before decoding. MP3 decoding trims Xing/LAME encoder delay and padding before applying sample-accurate seeks; decoder state and PCM output are bounded by the memory budget. Input-byte and memory limits apply separately. Mono PCM16 audio can be encoded losslessly to FLAC using `-c:a flac`, `-f flac`, or a `.flac` output filename. The encoder uses bounded verbatim frames and preserves existing output when admission or cancellation fails. Compressed FLAC stream copy remains unsupported.

Native `ffmpeg -i audio.ogg -f f32le -` decodes mono/stereo Ogg Vorbis to PCM without host codecs or a TypeScript bridge. WAV output, sample seeking, and audio filters share the PCM conversion path. Decoder setup, decoded samples, and output respect shell budgets; malformed input leaves existing output intact. Chained or multiplexed Ogg streams and Vorbis stream copy to PCM are unsupported.

Native `ffmpeg` decodes mono/stereo Ogg Opus to raw PCM, WAV, or W64 without host codecs. It honors pre-skip, final sample trimming, header gain, and input/output seeking at 48 kHz. Decoder state, Ogg metadata, and decoded PCM share the memory budget; damaged streams fail before replacing output. Chained or multiplexed streams and surround channel mappings remain unsupported.

For native PCM output, `-af adelay=1:all=1` inserts one millisecond of silence before every channel while retaining all input samples. Delays default to milliseconds; use `s` for seconds or `S` for sample frames, and `|` to specify different delays per channel. Output seeking and duration include the inserted silence.

For native PCM output, `-af atrim=start_sample=10:end_sample=40` keeps sample frames 10 through 39 across all channels, preserving sample precision and timestamps. Either bound is optional; trims can be chained and combined with `volume` and `areverse`. Time-based `atrim` options and sample-index trimming after `atempo` remain unsupported.

`amix` accepts unequal durations and per-input `weights` (for example, `amix=inputs=2:weights=1 2`), adjusts normalized gain as inputs end, and supports `dropout_transition` (two seconds by default, zero for immediate adjustment). Numeric duration selectors are `0` (longest), `1` (shortest), and `2` (first). The second positional argument selects duration: `amix=2:shortest` is equivalent to `amix=inputs=2:duration=shortest`; `longest` and `first` are also supported.

Shell `[[ ... ]]` predicates inspect virtual descriptors (`/dev/stdin`, `/dev/stdout`, `/dev/stderr`, and `/dev/fd/N`), including open files whose names have been removed. Pattern classes honor `LC_ALL`, `LC_CTYPE`, and `LANG`; regex ranges and single-character collation/equivalence elements use the selected collation locale. Regex backreferences preserve `BASH_REMATCH` and share the shell’s iteration and nesting limits. These predicates never inspect host process descriptors.

`compgen -c` discovers the current native shell namespace, registered custom commands, and executable files on the virtual `PATH`; explicit path prefixes can discover mounted executables. Completion reads users, groups, services, and hosts only from the supplied Fuse filesystem (`/etc/passwd`, `/etc/group`, `/etc/services`, and `HOSTFILE` or `/etc/hosts`). The `binding` and `disabled` actions return no candidates because this runtime has no corresponding state. Completion never scans host executables.

Native `tar` reads old GNU sparse archives and PAX sparse versions 0.0, 0.1, and 1.0. Listing reports logical sizes; extraction and comparison expand holes within the shell's expansion and memory budgets. Archive mutation preserves sparse records unchanged. GNU volume records and SCHILY/SUN storage metadata remain unsupported. Mutations reject nonzero trailing data unless `--ignore-zeros` explicitly enables reading concatenated archives.

Background shell lists (`&`) run alongside foreground commands, sharing the supplied filesystem and execution budgets while keeping shell variables and working directories local. `wait` collects their exit status, and `kill` cancels unfinished work. `exec` collects output until its children finish. `PoeAgentShellHost` returns a live background handle immediately; `read_background` reports running or exited status, and `kill_background` interrupts pending work. Native agent jobs run on worker threads. WebAssembly background execution uses the asynchronous `exec` API and requires WebAssembly Promise Integration.

Virtual job records support `kill -STOP` / `kill -CONT` (also `-s` and numeric `-n` signals), `jobs -s` / `jobs -r`, and stop statuses from `wait`. Resuming preserves the job’s eventual exit status; CHLD, URG, and WINCH leave it unchanged. These signals apply to shell job records and never target host processes.

Native `dot` and `neato` implement a bounded portable Graphviz profile. `-Kdot` selects layered layout and `-Kneato` selects spring layout. Output defaults to SVG; `-T` accepts `svg`, `pdf`, `png`, `jpg`, `jpeg`, `webp`, `json`, `dot`, `canon`, and `plain`. Other layouts, including `fdp`, `sfdp`, `circo`, and `twopi`, and unlisted output formats return an error before writing output. Input bytes, graph size, layout work, raster pixels, and output bytes remain bounded. This profile matches the pinned Safe Bash 1.0.43 companion; newer JavaScript command packages may support additional formats. It does not promise full native Graphviz compatibility.

`OverlayFuse` copies lower regular files, directories, and symlinks into its writable upper layer when needed. Copy-up returns `ENOTSUP` for a lower regular file with multiple hardlinks: copying one name would split the shared inode from its other names. It also refuses lower special files (devices, FIFOs, and sockets), whose behavior cannot be preserved by copying bytes. These restrictions preserve the lower layer; use ordinary files or prepare the entries in the writable upper layer when mutations are required.

Native `tail -n N file` scans backward in bounded blocks when the filesystem supports seekable snapshots; `tail -c N file` reads directly from the suffix offset. Input budgets count the bytes actually read. Stdin, `+N` mode, and filesystems without this capability use streaming reads.

Native `qpdf input.pdf --list-attachments --verbose` reports attachment filenames, descriptions, stream references, stored dates, MIME types, and checksums without decoding the payloads. Missing optional metadata stays blank; `--show-attachment=key` exports the original decoded bytes. Native `qpdf input.pdf --optimize-images output.pdf` converts eligible 8-bit DeviceGray, DeviceRGB, and DeviceCMYK image XObjects to JPEG only when the JPEG payload is smaller. Images must exceed 128 pixels in both dimensions and 16,384 pixels in area. This is lossy optimization; existing JPEGs, soft masks, Decode arrays, and shared image references are preserved. Caller memory and byte limits still apply.

Native `pdftotext` and text-based `pdftohtml` extraction support horizontal `UniKS-UTF16-H`, `UniKS-UCS2-H`, `UniCNS-UTF16-H`, and `UniGB-UTF16-H` PDFs, preserving Unicode text and CID widths. These mappings do not supply CJK raster fonts or vertical-map support. `pdftohtml -xml -noroundcoord` preserves text coordinates and dimensions with six decimal places; XML output keeps rounded integers by default. `pdftohtml -wbt <percent>` adjusts inferred word spacing in HTML and XML (default 10 percent of character height), preserving literal spaces and text geometry. `pdftotext -fixed <points>` forces physical layout with the requested character width, preserving column indentation and row gaps. With `pdftotext -raw -nopgbrk`, nonempty pages are separated by a line ending in the selected `-eol` convention; empty pages add no blank lines, and the final page receives no extra newline. Native `pdftotext`, `pdfinfo`, `pdfimages`, `pdftoppm`, and `pdftocairo` can recover complete Flate content, image, and XML metadata streams missing only their zlib checksum. Recovery emits a warning (suppressed by `-q` where supported); incomplete payloads, partial trailers, and incorrect checksums still fail, and caller limits still apply. Strict PDF rewrite and validation paths retain their existing behavior. Native `pdfinfo -struct` prints the logical tag tree with element IDs, decoded titles, and direct attributes; `-struct-text` adds the text associated with page marked-content IDs, including `Identity-H` CID-CFF text decoded through `ToUnicode` and explicit simple-font glyph names. Undecodable tagged text fails with empty stdout. `-meta` takes precedence over either structure flag.

Native `pdftocairo -ps` preserves ordinary opaque paths and standard-font text as scalable vectors, independent of raster DPI. Text uses font outlines. Unsupported painting, including images and transparency, retains bounded raster fallback; EPS and pixel crop/scale requests retain their existing raster output. Native `pdftocairo -ps -paperw 220 -paperh 240` centers each rendered page on the requested paper, shrinking to fit and orienting the paper for landscape pages; `-origpagesizes` preserves source sizes. Native `pdftoppm -overprint` simulates DeviceCMYK path and text overprint: with the corresponding `op`/`OP` state enabled and `OPM 1`, zero-valued process components preserve the underlying ink. Native `pdftoppm -thinlinemode shape` snaps isolated, axis-aligned thin rectangular strokes to one-pixel coverage proportional to their width; other stroke shapes retain their existing rendering. Native `pdftoppm` and `pdftocairo` raster output respects default optional-content group visibility (`BaseState` plus `ON`/`OFF` overrides) for marked-content drawing, including nested spans. Native `pdftoppm` and `pdftocairo` render embedded TrueType fonts with named `MacRomanEncoding` and Macintosh format-0 or format-6 character maps, including ligatures from the embedded outlines. They also render simple embedded `/Type1` fonts with `/FontFile3 /Type1C` from their actual CFF outlines, including encoding differences and local/global subroutines. Decoded glyphs are reused within the document and obey the caller’s PDF work and memory allowances. CID-CFF, vertical fonts, other Type1 programs, and unsupported Type2 operators fail before replacing output.

Native `pdftoppm` and `pdftocairo` render JPEG 2000 (`JPXDecode`) images, including palette mappings, channel definitions, and higher component precision such as 16-bit grayscale. Explicit PDF DeviceRGB or DeviceGray takes precedence over the embedded color space; when omitted, the JP2 color space or RGB ICC profile supplies the color conversion. Decoder work limits and caller byte and memory allowances apply. Native `pdfimages -jp2` and `-all` export ordinary JPX images as exact stored `.jp2` streams without decoding pixels, including 16-bit grayscale. Input, output, and working-memory limits still apply. Embedded alpha remains unsupported and fails before replacing output; rendering JPX composition also remains unsupported.

Native `pdftoppm` and `pdftocairo` render bounded Type3 CharProcs with explicit Differences encodings, FontMatrix transforms, declared widths, and nested font resources. Glyph graphics state stays local. Unsupported glyph operators and resource or execution limits fail before replacing output files.

Native `pdftoppm` and `pdftocairo` also render colored and uncolored Type-1 tiling patterns whose cells use filled or stroked paths, device gray/RGB/CMYK colors, transforms, and saved graphics state. Uncolored cells inherit the color selected with the pattern. Cell bounding boxes, positive or negative steps, pattern matrices, and page clipping are respected. `pdftocairo -svg` exports colored path cells as clipped SVG vector patterns, including patterns inside transformed forms, within the caller’s output and memory limits. Patterned strokes or text, dashed or hairline cell strokes, and nested cell content remain unsupported. Tile work, parser, and memory allowances apply; failures preserve existing output.

Native `xan shuffle [input.csv]` shuffles data rows while preserving the header and duplicate rows. Use `-n/--no-headers`, `-d/--delimiter`, and `-o/--output` for headerless data, custom input delimiters, and virtual-file output. Input, output, retained rows, and shuffle work obey shell limits; invalid CSV and resource failures leave existing output intact. This bounded in-memory profile does not support `--seed` or `--external`.

Native `xan eval '2 * (3 + 4)'` prints `14`. It accepts dummy comma-separated headers (`-H/--headers`) and row values (`-R/--row`), using the bounded arithmetic, literal, column, and `upper`/`lower`/`trim`/`len` expression profile. Expression work, memory, and output remain limited by the shell budgets; file output uses virtual shell redirection. Other Moonblade expressions and `--explain` are unsupported.

Command coverage depends on the selected backend and supplied capabilities. Native-only execution and a TypeScript companion are distinct modes; do not infer full native parity from a bridged result. WebAssembly integrations that suspend into JavaScript need a compatible runtime. Filesystem adapters, network access, and trusted custom commands remain host responsibilities. The crate uses shared Rust engines and third-party dependencies; it is not a zero-dependency implementation. See [Cargo metadata](Cargo.toml) and the adjacent license notices for requirements and licensing.

`ShellLimits::max_pdf_parser_tokens` bounds each PDF reader, including nested values, cross-reference entries, and compressed object streams; the default is 1,000,000. Dense PDFs can use a larger explicit allowance through `shell.set_limits(ShellLimits { max_pdf_parser_tokens: 4_000_000, max_memory_bytes: 4 * 1024 * 1024 * 1024, ..Default::default() })`. The JavaScript SDK accepts `limits: { maxPdfParserTokens: 4_000_000, maxMemoryBytes: 4 * 1024 * 1024 * 1024 }`. JavaScript limits must be nonnegative safe integers; `maxMemoryBytes` also accepts `Infinity`. Values above 4,294,967,295 saturate at that Wasm32 maximum, and `undefined` leaves the current limit unchanged. Invalid values reject the whole `setLimits` update before applying any limits. Zero remains zero; for token limits it rejects parsing. Input, output, memory, and execution limits remain independent.

See [Safe Bash](../safe-bash/README.md) for the JavaScript API and [Poe Agent Rust](../poe-agent-rust/README.md) for agent integration.
