use git_rust::fs::{FileStat, FileSystem, FsError};
use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

#[derive(Debug)]
struct CountingFs {
    fs: MemoryFs,
    object_reads: AtomicUsize,
}

impl FileSystem for CountingFs {
    fn stat(&self, path: &str, follow: bool) -> Result<FileStat, FsError> {
        if follow {
            self.fs.stat(path)
        } else {
            self.fs.lstat(path)
        }
    }
    fn read_file(&self, path: &str) -> Result<Vec<u8>, FsError> {
        if path.contains("/objects/") {
            self.object_reads.fetch_add(1, Ordering::Relaxed);
        }
        self.fs.read_file(path)
    }
    fn readdir(&self, path: &str) -> Result<Vec<String>, FsError> {
        self.fs.readdir(path)
    }
    fn readlink(&self, path: &str) -> Result<Vec<u8>, FsError> {
        self.fs.readlink(path)
    }
    fn write_file(&self, _: &str, _: &[u8], _: u32) -> Result<(), FsError> {
        panic!("listing wrote a file")
    }
    fn mkdir(&self, _: &str) -> Result<(), FsError> {
        panic!("listing created a directory")
    }
    fn remove(&self, _: &str, _: bool) -> Result<(), FsError> {
        panic!("listing removed a file")
    }
    fn symlink(&self, _: &str, _: &str) -> Result<(), FsError> {
        panic!("listing created a symlink")
    }
}

#[test]
fn stash_formats_load_objects_only_for_commit_fields_or_filters() {
    let fs = MemoryFs::new();
    let bytes =
        git_rust::utils::zlib_inflate(include_bytes!("fixtures/stash-native.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    let backend = Arc::new(CountingFs {
        fs,
        object_reads: AtomicUsize::new(0),
    });
    let fs = MemoryFs::with_filesystem(backend.clone());
    // Recorded native Git 2.56.1 outputs from the in-memory fixture.
    for (options, expected, reads_objects) in [
        (
            vec![],
            "stash@{0}: On main: fifth beta\nstash@{1}: On main: fourth café\n",
            false,
        ),
        (vec!["--format=%gd"], "stash@{0}\nstash@{1}\n", false),
        (
            vec!["--format=%H|%h", "-1"],
            "ee484b38c83b7323405604f60a89136ccb42dfe8|ee484b3\n",
            false,
        ),
        (
            vec!["--oneline", "-1"],
            "ee484b3 refs/stash@{0}: On main: fifth beta\n",
            false,
        ),
        (
            vec!["--format=%an|%ae|%cn|%ce", "-1"],
            "Audit A|audit@example.invalid|Audit A|audit@example.invalid\n",
            true,
        ),
        (vec!["--format=format:%gd"], "stash@{0}\nstash@{1}", false),
        (
            vec!["--format=tformat:%gd"],
            "stash@{0}\nstash@{1}\n",
            false,
        ),
        (
            vec!["--format=literal café"],
            "literal café\nliteral café\n",
            false,
        ),
        (vec!["--format="], "\n\n", false),
        (
            vec!["--format=%%s|%%gd|%gd%n"],
            "%s|%gd|stash@{0}\n\n%s|%gd|stash@{1}\n\n",
            false,
        ),
        (
            vec!["--format=%gd|%gs"],
            "stash@{0}|On main: fifth beta\nstash@{1}|On main: fourth café\n",
            false,
        ),
        (
            vec!["--format=%gd", "--date=short", "--skip=1"],
            "stash@{2000-01-04}\nstash@{2000-01-03}\n",
            false,
        ),
        (
            vec!["--format=%gd|%s"],
            "stash@{0}|On main: fifth beta\nstash@{1}|On main: fourth café\n",
            true,
        ),
        (
            vec!["--format=%gd", "--grep=alpha"],
            "stash@{2}\nstash@{4}\n",
            true,
        ),
        (
            vec!["--format=%gd", "--author=Audit B"],
            "stash@{1}\nstash@{3}\n",
            true,
        ),
        (
            vec!["--format=%gd", "--committer=Audit B"],
            "stash@{1}\nstash@{3}\n",
            true,
        ),
    ] {
        backend.object_reads.store(0, Ordering::Relaxed);
        let mut args = vec!["stash", "list", "-2"];
        args.extend(options);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args:?}"
        );
        assert_eq!(
            backend.object_reads.load(Ordering::Relaxed) > 0,
            reads_objects,
            "{args:?}"
        );
    }
}
