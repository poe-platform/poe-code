fn main() {
    use std::io::Write;
    let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    for name in ["eng", "osd"] {
        let path = format!("assets/{name}.traineddata");
        let mut compressed = Vec::new();
        {
            let mut writer = brotli::CompressorWriter::new(&mut compressed, 4096, 11, 24);
            writer.write_all(&std::fs::read(&path).unwrap()).unwrap();
        }
        std::fs::write(output.join(format!("{name}.traineddata.br")), compressed).unwrap();
        println!("cargo:rerun-if-changed={path}");
    }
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
}
