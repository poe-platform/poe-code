use std::{env, fs, path::Path};

fn main() {
    // npm's build prepares the shared compatibility sources. The source archive
    // carries the same assets so recipients can relink with only Rust installed.
    let (prepared, engine) = [
        ("native", "engine/quickjs.wasm"),
        ("dist/native", "dist/platform/node.wasm"),
        (
            "../../node_modules/safe-bash-command-node/dist/native",
            "../../node_modules/safe-bash-command-node/dist/platform/node.wasm",
        ),
    ]
    .into_iter()
    .map(|(assets, engine)| (Path::new(assets), Path::new(engine)))
    .find(|(assets, engine)| assets.join("snapshot.bin").is_file() && engine.is_file())
    .expect("Run the Node command's npm build, or install its pinned published package");
    println!("cargo:rerun-if-changed={}", prepared.display());
    println!("cargo:rerun-if-changed={}", engine.display());
    let output = env::var("OUT_DIR").unwrap();
    fs::copy(engine, Path::new(&output).join("quickjs.wasm")).unwrap();
    for source in fs::read_dir(prepared).unwrap() {
        let source = source.unwrap();
        fs::copy(source.path(), Path::new(&output).join(source.file_name())).unwrap();
    }
}
