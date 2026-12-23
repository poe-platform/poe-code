fn main() {
    napi_build::setup();
    println!("cargo:rustc-link-arg=-Wl,--wrap=_ZN9tesseract11get_debugfpEv");
}
