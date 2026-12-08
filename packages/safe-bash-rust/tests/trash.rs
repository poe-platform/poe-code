use safe_bash_rust::vfs::{TrashBackend, TrashItem, TrashLocation};
use safe_bash_rust::{FileStat, MemoryVfs, SafeBashFs, Shell, ShellOptions, VfsFileEntry};
use std::sync::{Arc, Mutex};
struct Trash {
    memory: MemoryVfs,
    calls: Mutex<Vec<String>>,
    plain: bool,
}
impl TrashBackend for Trash {
    fn put(&self, path: &str) -> Result<(), String> {
        if path == "/denied" {
            return Err("EACCES: denied".into());
        }
        self.calls.lock().unwrap().push(path.into());
        self.memory.mkdir_all("/.trash/files")?;
        self.memory.rename(path, "/.trash/files/item", true)
    }
    fn list(&self, _path: &str) -> Result<Vec<TrashItem>, String> {
        if !self.memory.exists("/.trash/files/item") {
            return Ok(vec![]);
        }
        Ok(vec![TrashItem {
            name: "item".into(),
            path: "/a".into(),
            deletion_date: "2026-11-25T00:00:00".into(),
        }])
    }
    fn restore(&self, _: &str, _: &str) -> Result<(), String> {
        self.memory.rename("/.trash/files/item", "/a", true)
    }
}
impl SafeBashFs for Trash {
    fn trash(&self, path: &str) -> Result<Option<TrashLocation<'_>>, String> {
        Ok(Some(TrashLocation {
            backend: self,
            path: path.into(),
        }))
    }
    fn read_file(&self, p: &str) -> Result<Vec<u8>, String> {
        self.memory.read_file(p)
    }
    fn write_file(&self, p: &str, b: &[u8]) -> Result<(), String> {
        self.memory.write_file(p, b)
    }
    fn mkdir_all(&self, p: &str) -> Result<(), String> {
        self.memory.mkdir_all(p)
    }
    fn remove_path(&self, path: &str) -> Result<(), String> {
        self.memory.remove_path(path)
    }
    fn remove_one(&self, path: &str, directory: bool) -> Result<(), String> {
        self.memory.remove_one(path, directory)
    }
    fn remove_unchanged_entry(
        &self,
        path: &str,
        parent: &FileStat,
        expected: &FileStat,
    ) -> Result<(), String> {
        self.memory.remove_unchanged_entry(path, parent, expected)
    }
    fn link_free_memory(&self) -> bool {
        self.plain && self.memory.link_free_memory()
    }
    fn exists(&self, p: &str) -> bool {
        self.memory.exists(p)
    }
    fn is_dir(&self, p: &str) -> bool {
        self.memory.is_dir(p)
    }
    fn list_dir(&self, p: &str) -> Result<Vec<String>, String> {
        self.memory.list_dir(p)
    }
    fn symlink(&self, t: &str, p: &str) -> Result<(), String> {
        self.memory.symlink(t, p)
    }
    fn readlink(&self, p: &str) -> Result<String, String> {
        self.memory.readlink(p)
    }
    fn lstat(&self, p: &str) -> Result<FileStat, String> {
        self.memory.lstat(p)
    }
    fn stat(&self, p: &str) -> Result<FileStat, String> {
        self.memory.stat(p)
    }
    fn export_entries(&self) -> Result<Vec<VfsFileEntry>, String> {
        self.memory.export_entries()
    }
    fn replace_entries(&self, e: &[VfsFileEntry]) -> Result<(), String> {
        self.memory.replace_entries(e)
    }
}
#[test]
fn ordinary_removal_is_separate_from_explicit_trash() {
    for plain in [false, true] {
        let fs = Arc::new(Trash {
            memory: MemoryVfs::new(),
            calls: Mutex::new(vec![]),
            plain,
        });
        fs.mkdir_all("/a/sub").unwrap();
        fs.write_file("/a/sub/file", b"saved").unwrap();
        fs.write_file("/file", b"saved").unwrap();
        fs.write_file("/denied", b"saved").unwrap();
        let held = fs.memory.open_read_file("/a/sub/file", false).unwrap();
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        assert_ne!(shell.exec("rm /a").unwrap().exit_code, 0);
        assert_eq!(shell.exec("rm -f /missing").unwrap().exit_code, 0);
        let result = shell.exec("rm /file").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(fs.calls.lock().unwrap().is_empty());
        let result = shell.exec("rm -rf /a && trash-list").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(fs.calls.lock().unwrap().is_empty());
        assert!(result.stdout.is_empty());
        assert!(!fs.exists("/file"));
        assert!(!fs.exists("/a"));
        assert_eq!(held.read(0, 5).unwrap(), b"saved");
        fs.mkdir_all("/a/sub").unwrap();
        fs.write_file("/a/sub/file", b"saved").unwrap();
        let declined = shell.exec("printf 'n\\n' | rm -ri /a").unwrap();
        assert_eq!(declined.exit_code, 0, "{}", declined.stderr);
        assert_eq!(fs.read_file("/a/sub/file").unwrap(), b"saved");
        let interactive = shell
            .exec("printf 'y\\ny\\ny\\ny\\ny\\n' | rm -ri /a")
            .unwrap();
        assert_eq!(interactive.exit_code, 0, "{}", interactive.stderr);
        assert!(interactive.stderr.contains("descend into directory"));
        assert!(interactive.stderr.contains("remove regular file"));
        assert!(fs.calls.lock().unwrap().is_empty());
        assert!(!fs.exists("/a"));
        fs.mkdir_all("/a/sub").unwrap();
        fs.write_file("/a/sub/file", b"saved").unwrap();
        let result = shell.exec("trash-put /a && trash-list").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(*fs.calls.lock().unwrap(), ["/a"]);
        assert_eq!(
            fs.read_file("/.trash/files/item/sub/file").unwrap(),
            b"saved"
        );
        assert!(result.stdout.contains("item\t2026-11-25"));
        assert_eq!(shell.exec("trash-restore item").unwrap().exit_code, 0);
        assert_eq!(fs.read_file("/a/sub/file").unwrap(), b"saved");
        assert_eq!(shell.exec("trash-put /a").unwrap().exit_code, 0);
        assert_eq!(fs.calls.lock().unwrap().len(), 2);
        assert_ne!(shell.exec("trash-put /denied").unwrap().exit_code, 0);
        assert_eq!(fs.read_file("/denied").unwrap(), b"saved");
        let result = shell.exec("rm /denied && trash-list").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stdout.contains("item\t2026-11-25"));
        assert_eq!(fs.calls.lock().unwrap().len(), 2);
        assert_eq!(shell.exec("trash-restore item").unwrap().exit_code, 0);
        assert_eq!(fs.read_file("/a/sub/file").unwrap(), b"saved");
    }
}
