use git_rust::fs::{FileStat, FileSystem, FsError};
use git_rust::{MemoryFs, execute_git_cli};
use std::sync::Arc;

#[derive(Debug)]
struct RefOnlyFs(MemoryFs);

impl FileSystem for RefOnlyFs {
    fn stat(&self, path: &str, follow: bool) -> Result<FileStat, FsError> {
        if follow {
            self.0.stat(path)
        } else {
            self.0.lstat(path)
        }
    }

    fn read_file(&self, path: &str) -> Result<Vec<u8>, FsError> {
        assert!(
            !path.contains("/objects/"),
            "name listing read object: {path}"
        );
        self.0.read_file(path)
    }

    fn readdir(&self, path: &str) -> Result<Vec<String>, FsError> {
        self.0.readdir(path)
    }

    fn readlink(&self, path: &str) -> Result<Vec<u8>, FsError> {
        self.0.readlink(path)
    }

    fn write_file(&self, _: &str, _: &[u8], _: u32) -> Result<(), FsError> {
        panic!("name listing wrote a file")
    }

    fn mkdir(&self, _: &str) -> Result<(), FsError> {
        panic!("name listing created a directory")
    }

    fn remove(&self, _: &str, _: bool) -> Result<(), FsError> {
        panic!("name listing removed a file")
    }

    fn symlink(&self, _: &str, _: &str) -> Result<(), FsError> {
        panic!("name listing created a symlink")
    }
}

#[test]
fn name_and_pattern_listings_do_not_read_target_objects() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    let oid = git_rust::write_blob(&fs, "/repo/.git", &[b'x'; 16_384]).unwrap();
    for name in ["document", "v1", "v2"] {
        fs.write_str(&format!("/repo/.git/refs/tags/{name}"), &oid);
    }
    for packed in [false, true] {
        if packed {
            fs.write_str(
                "/repo/.git/packed-refs",
                &format!("# pack-refs with: peeled fully-peeled sorted\n{oid} refs/tags/document\n{oid} refs/tags/v1\n{oid} refs/tags/v2\n"),
            );
            fs.rm_recursive("/repo/.git/refs/tags").unwrap();
        }
        let refs = MemoryFs::with_filesystem(Arc::new(RefOnlyFs(fs.clone())));
        for (args, expected) in [
            (vec!["tag"], "document\nv1\nv2\n"),
            (vec!["tag", "-l"], "document\nv1\nv2\n"),
            (vec!["tag", "--list", "v*"], "v1\nv2\n"),
            (vec!["tag", "-n0", "v1", "document"], "document\nv1\n"),
            (vec!["tag", "-l", "--sort=-refname"], "v2\nv1\ndocument\n"),
            (
                vec!["tag", "-l", "--sort=version:refname", "v*"],
                "v1\nv2\n",
            ),
            (vec!["tag", "-l", "absent*"], ""),
        ] {
            let result = execute_git_cli(&refs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{args:?}");
            assert_eq!(result.stdout, expected, "{args:?}, packed={packed}");
        }
    }
}
