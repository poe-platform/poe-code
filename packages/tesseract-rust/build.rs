fn main() {
    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .include("vendor")
        .file("src/model.cpp")
        .file("src/diagnostics.cpp")
        .compile("poe_tesseract_model");
    println!("cargo:rustc-link-arg=-Wl,--wrap=_ZN9tesseract11get_debugfpEv");
    println!("cargo:rerun-if-changed=src/model.cpp");
    println!("cargo:rerun-if-changed=src/diagnostics.cpp");
    println!("cargo:rerun-if-changed=vendor");
    println!("cargo:rerun-if-changed=assets/eng.traineddata");
}
