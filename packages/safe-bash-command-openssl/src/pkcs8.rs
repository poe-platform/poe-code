use rsa::pkcs8::{
    PrivateKeyInfo,
    der::{Decode, Reader, SliceReader, Tag, TagNumber, Tagged, asn1::AnyRef},
};

pub fn decode(bytes: &[u8]) -> rsa::pkcs8::der::Result<PrivateKeyInfo<'_>> {
    let info = PrivateKeyInfo::from_der(bytes)?;
    // PrivateKeyInfo validates key/version fields but skips attributes.
    AnyRef::from_der(bytes)?.sequence(|reader| {
        for _ in 0..3 {
            reader.decode::<AnyRef<'_>>()?;
        }
        let mut previous = None;
        while !reader.is_finished() {
            let field: AnyRef<'_> = reader.decode()?;
            let tag = field.tag();
            if !tag.is_context_specific() || previous.is_some_and(|number| tag.number() <= number) {
                return Err(tag.value_error());
            }
            previous = Some(tag.number());
            if tag.number() == TagNumber::N0 {
                // OpenSSL accepts both constructed and primitive attribute tags.
                let mut attributes = SliceReader::new(field.value())?;
                while !attributes.is_finished() {
                    attributes.sequence(|attribute| {
                        // Keep unknown OIDs opaque: const-oid rejects valid short
                        // encodings such as 1.2.3 and imposes a fixed size limit.
                        let oid: AnyRef<'_> = attribute.decode()?;
                        oid.tag().assert_eq(Tag::ObjectIdentifier)?;
                        let mut start = true;
                        for &byte in oid.value() {
                            if start && byte == 0x80 {
                                return Err(oid.tag().value_error());
                            }
                            start = byte & 0x80 == 0;
                        }
                        if oid.value().is_empty() || !start {
                            return Err(oid.tag().value_error());
                        }
                        let values: AnyRef<'_> = attribute.decode()?;
                        values.tag().assert_eq(Tag::Set)?;
                        let mut values = SliceReader::new(values.value())?;
                        while !values.is_finished() {
                            values.decode::<AnyRef<'_>>()?;
                        }
                        Ok(())
                    })?;
                }
            }
        }
        Ok(())
    })?;
    Ok(info)
}
