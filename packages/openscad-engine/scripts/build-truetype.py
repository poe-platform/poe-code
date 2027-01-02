"""Regenerate the portable TrueType hinter with pinned FreeType and WASI SDK.

Run from any directory with Python 3 on Linux x86_64. Downloads and compiler
outputs stay in the package and are removed after generation.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
SOURCES = [
    ("https://download.savannah.gnu.org/releases/freetype/freetype-2.13.2.tar.xz",
     "12991c4e55c506dd7f9b765933e62fd2be2e06d421505d7950a132e4f1bb484d"),
    ("https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-35/wasi-sdk-35.0-x86_64-linux.tar.gz",
     "92848e3c1e3ba924d88489232ab916af7e7ff143ae9dd5f0e437ee0ba4e88d72"),
]


def build(work):
    for url, checksum in SOURCES:
        archive = work / url.rsplit("/", 1)[1]
        urllib.request.urlretrieve(url, archive)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != checksum:
            raise ValueError("Source checksum mismatch: " + archive.name)
        with tarfile.open(archive) as source:
            source.extractall(work, filter="data")
    freetype = work / "freetype-2.13.2"
    sdk = work / "wasi-sdk-35.0-x86_64-linux"
    options = freetype / "include/freetype/config/ftoption.h"
    config = options.read_text()
    for option in ["FT_CONFIG_OPTION_USE_LZW", "FT_CONFIG_OPTION_USE_ZLIB",
                   "FT_CONFIG_OPTION_MAC_FONTS", "FT_CONFIG_OPTION_SVG",
                   "TT_CONFIG_OPTION_EMBEDDED_BITMAPS", "TT_CONFIG_OPTION_COLOR_LAYERS"]:
        config = config.replace("#define " + option, "#undef " + option)
    options.write_text(config + "\n#define FT_CONFIG_OPTION_DISABLE_STREAM_SUPPORT\n")
    # Charge every font instruction to the caller's existing operation budget.
    interpreter = freetype / "src/truetype/ttinterp.c"
    code = interpreter.read_text()
    needle = "      exc->opcode = exc->code[exc->IP];"
    assert code.count(needle) == 2
    interpreter.write_text('extern void hint_step(void);\n' + code.replace(needle, "      hint_step();\n" + needle))
    # Charge auto-hint control-flow edges, including loops, to the same budget.
    instrument = work / "autofit-step.c"
    instrument.write_text('extern void hint_step(void);\n'
                          'void __sanitizer_cov_trace_pc(void) { hint_step(); }\n')
    autofit = work / "autofit.o"
    subprocess.run([
        str(sdk / "bin/clang"), "-O2", "-DNDEBUG", "-DFT2_BUILD_LIBRARY",
        "-mllvm", "-wasm-enable-sjlj", "-fsanitize-coverage=trace-pc", "-I" + str(freetype / "include"),
        "-c", str(freetype / "src/autofit/autofit.c"), "-o", str(autofit),
    ], check=True, env={**os.environ, "TMPDIR": str(work)})
    output = work / "truetype.wasm"
    subprocess.run([
        str(sdk / "bin/clang"), "-O2", "-DNDEBUG", "-DFT2_BUILD_LIBRARY",
        "-mllvm", "-wasm-enable-sjlj",
        "-I" + str(freetype / "include"), "-mexec-model=reactor",
        str(ROOT / "native/truetype.c"), str(autofit), str(instrument),
        *[str(freetype / "src" / path) for path in [
            "base/ftbase.c", "base/ftdebug.c", "base/ftmm.c", "truetype/truetype.c", "sfnt/sfnt.c"]],
        "-lsetjmp",
        "-Wl,--export=prepare,--export=open_font,--export=load_glyph,--export=outline,--export=vertical_metrics,--export=glyph_advance",
        "-Wl,--initial-memory=2097152,--max-memory=67108864,--strip-all",
        "-o", str(output),
    ], check=True, env={**os.environ, "TMPDIR": str(work)})
    wasm = output.read_bytes()
    (ROOT / "src/truetype-wasm.json").write_text(json.dumps({
        "sources": [{"url": url, "sha256": checksum} for url, checksum in SOURCES],
        "sha256": hashlib.sha256(wasm).hexdigest(),
        "base64": base64.b64encode(wasm).decode(),
    }, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix=".truetype-build-", dir=ROOT) as directory:
        build(Path(directory))
