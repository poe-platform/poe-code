fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    if std::env::var_os("CARGO_FEATURE_NATIVE_OCR").is_some()
        && std::env::var("TARGET").as_deref() == Ok("x86_64-unknown-linux-gnu")
    {
        // Capture Tesseract diagnostics in the command's stderr, not host stderr.
        println!("cargo:rustc-link-arg=-Wl,--wrap=_ZN9tesseract11get_debugfpEv");
    }
    if std::env::var("TARGET").as_deref() == Ok("wasm32-unknown-unknown") {
        // Let a host install a typed stdin callback without adding a required import.
        println!("cargo::rustc-link-arg=--export-table");
        println!("cargo::rustc-link-arg=--growable-table");
        println!("cargo::rustc-link-arg=--export=__stack_pointer");
    }
}
