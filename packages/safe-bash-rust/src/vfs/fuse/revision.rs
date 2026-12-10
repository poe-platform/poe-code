use super::{EntryIdentity, FuseRevision};
use std::sync::Arc;

// Receipts carry a comparison at each backing layer. Bound the depth before
// allocating a chain received across a host boundary.
const MAX_LAYERS: usize = 64;
const WIRE_VERSION: u8 = 1;
const INVALID: &str = "EINVAL: malformed FUSE revision";
const TOO_DEEP: &str = "E2BIG: too many FUSE revision layers";

impl FuseRevision {
    // A host returns the token from its observation table. The inode scope
    // identifies the host session; no display-stat revision is involved.
    pub(crate) fn from_host_token(ino: super::FuseInode, token: u64) -> Self {
        Self {
            scope: ino.scope,
            identity: EntryIdentity::Host {
                scope: ino.scope,
                dev: 0,
                ino: ino.id,
            },
            version: token,
            backing: None,
        }
    }

    pub(crate) fn host_token(&self, session: u64) -> Result<u64, String> {
        if self.scope == session
            && self.backing.is_none()
            && matches!(self.identity, EntryIdentity::Host { scope, dev: 0, .. } if scope == session)
        {
            Ok(self.version)
        } else {
            Err("EAGAIN: revision belongs to a different filesystem".into())
        }
    }

    /// Return a provider's own unwrapped comparison for its atomic storage operation.
    pub fn provider_parts(&self, scope: u64) -> Result<(&EntryIdentity, u64), String> {
        if self.scope == scope && self.backing.is_none() {
            Ok((&self.identity, self.version))
        } else {
            Err("EAGAIN: revision belongs to a different filesystem".into())
        }
    }

    /// Encode the qualification, identity and version of every backing layer.
    pub fn to_wire_bytes(&self) -> Result<Vec<u8>, String> {
        let mut bytes = vec![WIRE_VERSION, 0];
        let mut next = Some(self);
        while let Some(layer) = next {
            if usize::from(bytes[1]) == MAX_LAYERS {
                return Err(TOO_DEEP.into());
            }
            bytes[1] += 1;
            bytes.extend_from_slice(&layer.scope.to_le_bytes());
            bytes.extend_from_slice(&layer.version.to_le_bytes());
            match layer.identity {
                EntryIdentity::Memory(dev, ino) | EntryIdentity::Unix(dev, ino) => {
                    bytes.push(if matches!(layer.identity, EntryIdentity::Memory(..)) {
                        0
                    } else {
                        1
                    });
                    bytes.extend_from_slice(&dev.to_le_bytes());
                    bytes.extend_from_slice(&ino.to_le_bytes());
                }
                EntryIdentity::Host { scope, dev, ino }
                | EntryIdentity::OverlayDirectory { scope, dev, ino } => {
                    bytes.push(if matches!(layer.identity, EntryIdentity::Host { .. }) {
                        2
                    } else {
                        3
                    });
                    bytes.extend_from_slice(&scope.to_le_bytes());
                    bytes.extend_from_slice(&dev.to_le_bytes());
                    bytes.extend_from_slice(&ino.to_le_bytes());
                }
            }
            next = layer.backing.as_deref();
        }
        Ok(bytes)
    }

    /// Decode an opaque receipt. The provider checks it against live storage
    /// when a caller submits a conditional operation.
    pub fn from_wire_bytes(mut bytes: &[u8]) -> Result<Self, String> {
        fn word(bytes: &mut &[u8]) -> Result<u64, String> {
            let word = bytes.split_off(..8).ok_or(INVALID)?;
            Ok(u64::from_le_bytes(word.try_into().unwrap()))
        }

        let [WIRE_VERSION, depth, rest @ ..] = bytes else {
            return Err(INVALID.into());
        };
        if *depth == 0 {
            return Err(INVALID.into());
        }
        let depth = usize::from(*depth);
        if depth > MAX_LAYERS {
            return Err(TOO_DEEP.into());
        }
        bytes = rest;
        let mut layers = Vec::with_capacity(depth);
        for _ in 0..depth {
            let scope = word(&mut bytes)?;
            let version = word(&mut bytes)?;
            let tag = *bytes.split_off_first().ok_or(INVALID)?;
            let identity = match tag {
                0 => EntryIdentity::Memory(word(&mut bytes)?, word(&mut bytes)?),
                1 => EntryIdentity::Unix(word(&mut bytes)?, word(&mut bytes)?),
                2 | 3 => {
                    let scope = word(&mut bytes)?;
                    let dev = word(&mut bytes)?;
                    let ino = word(&mut bytes)?;
                    if tag == 2 {
                        EntryIdentity::Host { scope, dev, ino }
                    } else {
                        EntryIdentity::OverlayDirectory { scope, dev, ino }
                    }
                }
                _ => return Err(INVALID.into()),
            };
            layers.push(Self {
                scope,
                identity,
                version,
                backing: None,
            });
        }
        if !bytes.is_empty() {
            return Err(INVALID.into());
        }
        let mut layers = layers.into_iter().rev();
        let mut revision = layers.next().unwrap();
        for mut outer in layers {
            outer.backing = Some(Arc::new(revision));
            revision = outer;
        }
        Ok(revision)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layer(identity: EntryIdentity, backing: Option<FuseRevision>) -> FuseRevision {
        FuseRevision {
            scope: u64::MAX - 1,
            identity,
            version: u64::MAX,
            backing: backing.map(Arc::new),
        }
    }

    #[test]
    fn provider_parts_require_the_issuing_scope_and_a_bare_receipt() {
        let receipt = layer(EntryIdentity::Unix(3, 4), None);
        assert_eq!(receipt.provider_parts(receipt.scope).unwrap(), (&EntryIdentity::Unix(3, 4), u64::MAX));
        assert!(receipt.provider_parts(7).is_err());
        let outer = layer(EntryIdentity::Memory(1, 2), Some(receipt));
        assert!(outer.provider_parts(outer.scope).is_err());
    }

    #[test]
    fn wire_preserves_all_identity_kinds_and_the_entire_backing_chain() {
        let mut revision = layer(EntryIdentity::Memory(0, u64::MAX), None);
        for identity in [
            EntryIdentity::Unix(u64::MAX, 0),
            EntryIdentity::Host {
                scope: 3,
                dev: 5,
                ino: 7,
            },
            EntryIdentity::OverlayDirectory {
                scope: 11,
                dev: 13,
                ino: 17,
            },
        ] {
            revision = layer(identity, Some(revision));
        }
        let bytes = revision.to_wire_bytes().unwrap();
        assert_eq!(FuseRevision::from_wire_bytes(&bytes).unwrap(), revision);
        for end in 0..bytes.len() {
            assert!(FuseRevision::from_wire_bytes(&bytes[..end]).is_err());
        }
        let mut invalid = bytes.clone();
        invalid.push(0);
        assert!(FuseRevision::from_wire_bytes(&invalid).is_err());
        for (index, value) in [(0, 0), (1, 0), (1, 65), (18, 4)] {
            let mut invalid = bytes.clone();
            invalid[index] = value;
            assert!(FuseRevision::from_wire_bytes(&invalid).is_err());
        }
    }

    #[test]
    fn host_tokens_are_qualified_by_the_session_that_issued_them() {
        let ino = super::super::FuseInode { scope: 3, id: 5 };
        let receipt = FuseRevision::from_host_token(ino, u64::MAX);
        let decoded = FuseRevision::from_wire_bytes(&receipt.to_wire_bytes().unwrap()).unwrap();
        assert_eq!(decoded.host_token(3).unwrap(), u64::MAX);
        assert!(decoded.host_token(4).is_err());
        assert!(
            layer(EntryIdentity::Memory(3, 5), None)
                .host_token(3)
                .is_err()
        );
        let overlay = FuseRevision {
            backing: Some(Arc::new(receipt.clone())),
            ..receipt
        };
        assert!(overlay.host_token(3).is_err());
    }

    #[test]
    fn wire_depth_is_bounded_in_both_directions() {
        let mut revision = layer(EntryIdentity::Unix(1, 2), None);
        for _ in 1..MAX_LAYERS {
            revision = layer(EntryIdentity::Unix(1, 2), Some(revision));
        }
        let bytes = revision.to_wire_bytes().unwrap();
        assert_eq!(FuseRevision::from_wire_bytes(&bytes).unwrap(), revision);
        assert_eq!(
            layer(EntryIdentity::Unix(1, 2), Some(revision))
                .to_wire_bytes()
                .unwrap_err(),
            TOO_DEEP
        );
    }
}
