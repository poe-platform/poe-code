use crate::{GitConfigManager, MemoryFs};
use safe_bash_checksum_engine::Digest;

/// Hash algorithm recorded by a repository's `extensions.objectFormat`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ObjectFormat {
    #[default]
    Sha1,
    Sha256,
}

impl ObjectFormat {
    pub fn from_repo(fs: &MemoryFs, gitdir: &str) -> Self {
        match GitConfigManager::get(fs, gitdir)
            .get("extensions.objectformat")
            .as_ref()
            .map(|value| value.as_str())
        {
            Some(value) if value == "sha256" => Self::Sha256,
            _ => Self::Sha1,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Sha1 => "sha1",
            Self::Sha256 => "sha256",
        }
    }

    pub fn bytes(self) -> usize {
        match self {
            Self::Sha1 => 20,
            Self::Sha256 => 32,
        }
    }

    pub fn valid_oid(self, oid: &str) -> bool {
        oid.len() == self.bytes() * 2 && oid.bytes().all(|b| b.is_ascii_hexdigit())
    }

    pub fn empty_tree(self) -> &'static str {
        match self {
            Self::Sha1 => "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
            Self::Sha256 => "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
        }
    }

    pub fn checksum(self, bytes: &[u8]) -> Vec<u8> {
        let mut digest = Digest::checksum(self.name(), self.bytes() * 8).unwrap();
        for chunk in bytes.chunks(64 * 1024) {
            crate::execution::reserve(0);
            digest.update(chunk);
        }
        let mut result = vec![0; self.bytes()];
        digest.finish(&mut result);
        result
    }

    pub fn hash_object(self, kind: &str, bytes: &[u8]) -> String {
        let mut digest = Digest::checksum(self.name(), self.bytes() * 8).unwrap();
        digest.update(format!("{kind} {}\0", bytes.len()).as_bytes());
        for chunk in bytes.chunks(64 * 1024) {
            crate::execution::reserve(0);
            digest.update(chunk);
        }
        let mut result = [0; 32];
        digest.finish(&mut result[..self.bytes()]);
        crate::utils::to_hex(&result[..self.bytes()])
    }
}
