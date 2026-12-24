use std::{env, fs, path::Path};

fn main() {
    // npm's build prepares the shared compatibility sources. The source archive
    // carries the same assets so recipients can relink with only Rust installed.
    let prepared = [
        "native",
        "dist/native",
        "../../node_modules/safe-bash-command-node/dist/native",
    ]
    .into_iter()
    .map(Path::new)
    .find(|path| path.is_dir())
    .expect("Run the Node command's npm build, or install its pinned published package");
    println!("cargo:rerun-if-changed={}", prepared.display());
    let output = env::var("OUT_DIR").unwrap();
    for source in fs::read_dir(prepared).unwrap() {
        let source = source.unwrap();
        fs::copy(source.path(), Path::new(&output).join(source.file_name())).unwrap();
    }
}
