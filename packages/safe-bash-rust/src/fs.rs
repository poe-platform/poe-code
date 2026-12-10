pub use crate::vfs::*;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::fixtures::{contents, seed_directory, seed_file};
    use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
    use std::sync::Arc;

    #[test]
    fn unit_fs_reexports_normalize_and_memory_vfs() {
        assert_eq!(normalize_posix_path("/a/./b/../c"), "/a/c");
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/dir").unwrap();
        seed_file(&vfs, "/dir/test.txt", b"ok").unwrap();
        assert_eq!(contents(&vfs, "/dir/test.txt").unwrap(), b"ok");
    }

    #[test]
    fn unit_fs_reexports_overlay_and_mount_vfs() {
        let base = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_directory(&base, "/mnt").unwrap();
        seed_file(&base, "/base.txt", b"base").unwrap();
        let overlay = OverlayFuse::new(Arc::new(base.fuse()), Arc::new(upper.fuse())).unwrap();
        run_fuse_future(write_fuse_file(&overlay, b"/base.txt", b"upper", &Default::default())).unwrap();
        assert_eq!(run_fuse_future(read_fuse_file(&overlay, b"/base.txt", &Default::default())).unwrap(), b"upper");
    }
}
