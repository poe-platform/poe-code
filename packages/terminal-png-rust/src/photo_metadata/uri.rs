use super::{BUDGET, MAX_METADATA};

struct Reference<'a> {
    scheme: Option<&'a str>,
    authority: Option<&'a str>,
    path: &'a str,
    query: Option<&'a str>,
    fragment: Option<&'a str>,
}

fn parse(text: &str) -> Reference<'_> {
    let (text, fragment) = text
        .split_once('#')
        .map_or((text, None), |(a, b)| (a, Some(b)));
    let (text, query) = text
        .split_once('?')
        .map_or((text, None), |(a, b)| (a, Some(b)));
    let (scheme, text) = text
        .split_once(':')
        .filter(|(scheme, _)| {
            scheme
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic)
                && scheme
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"+.-".contains(&b))
        })
        .map_or((None, text), |(a, b)| (Some(a), b));
    let (authority, path) = text.strip_prefix("//").map_or((None, text), |text| {
        let end = text.find('/').unwrap_or(text.len());
        (Some(&text[..end]), &text[end..])
    });
    Reference {
        scheme,
        authority,
        path,
        query,
        fragment,
    }
}

// RFC 3986 resolution, retaining unresolved parent segments when the source
// document's own URI is unknown. XML base values can themselves be relative.
pub(super) fn resolve(base: &str, reference: &str) -> Result<String, &'static str> {
    if base.len().saturating_add(reference.len()) > MAX_METADATA {
        return Err(BUDGET);
    }
    let base = parse(base);
    let reference = parse(reference);
    let mut path = reference.path.to_owned();
    let mut query = reference.query;
    let scheme = reference.scheme.or(base.scheme);
    let authority = if reference.scheme.is_some() || reference.authority.is_some() {
        reference.authority
    } else {
        if path.is_empty() {
            path = base.path.to_owned();
            query = query.or(base.query);
        } else if !path.starts_with('/') {
            let directory = base.path.rfind('/').map_or("", |end| &base.path[..=end]);
            path.insert_str(
                0,
                if base.authority.is_some() && base.path.is_empty() {
                    "/"
                } else {
                    directory
                },
            );
        }
        base.authority
    };
    let rooted = path.starts_with('/');
    let relative = scheme.is_none() && authority.is_none() && !rooted;
    let mut normalized = String::with_capacity(path.len());
    let mut count = 0usize;
    let mut parts = path
        .strip_prefix('/')
        .unwrap_or(&path)
        .split('/')
        .peekable();
    while let Some(part) = parts.next() {
        let part = match part {
            "." => {
                if parts.peek().is_some() {
                    continue;
                }
                ""
            }
            ".." => {
                if count > 0 && normalized.rsplit('/').next() != Some("..") {
                    count -= 1;
                    normalized.truncate(normalized.rfind('/').unwrap_or(0));
                } else if relative {
                    if count > 0 {
                        normalized.push('/');
                    }
                    normalized.push_str("..");
                    count += 1;
                }
                if parts.peek().is_some() {
                    continue;
                }
                ""
            }
            part => part,
        };
        if count > 0 {
            normalized.push('/');
        }
        normalized.push_str(part);
        count += 1;
    }
    if rooted {
        normalized.insert(0, '/');
    }
    if relative && !path.is_empty() && normalized.is_empty() {
        normalized.push_str("./");
    }
    // Normalizing dots must not turn a path into a scheme or authority.
    if relative
        && (normalized.starts_with('/')
            || normalized
                .split('/')
                .next()
                .is_some_and(|part| part.contains(':')))
    {
        normalized.insert_str(0, "./");
    }
    if authority.is_none() && normalized.starts_with("//") {
        normalized.insert_str(0, "/.");
    }
    let mut output = String::new();
    if let Some(scheme) = scheme {
        output.push_str(scheme);
        output.push(':');
    }
    if let Some(authority) = authority {
        output.push_str("//");
        output.push_str(authority);
    }
    output.push_str(&normalized);
    if let Some(query) = query {
        output.push('?');
        output.push_str(query);
    }
    if let Some(fragment) = reference.fragment {
        output.push('#');
        output.push_str(fragment);
    }
    if output.len() > MAX_METADATA {
        return Err(BUDGET);
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::resolve;

    #[test]
    fn rfc3986_reference_examples() {
        for (reference, expected) in [
            ("g:h", "g:h"),
            ("g", "http://a/b/c/g"),
            ("./g", "http://a/b/c/g"),
            ("g/", "http://a/b/c/g/"),
            ("/g", "http://a/g"),
            ("//g", "http://g"),
            ("?y", "http://a/b/c/d;p?y"),
            ("g?y", "http://a/b/c/g?y"),
            ("#s", "http://a/b/c/d;p?q#s"),
            ("g#s", "http://a/b/c/g#s"),
            ("g?y#s", "http://a/b/c/g?y#s"),
            (";x", "http://a/b/c/;x"),
            ("g;x", "http://a/b/c/g;x"),
            ("g;x?y#s", "http://a/b/c/g;x?y#s"),
            ("", "http://a/b/c/d;p?q"),
            (".", "http://a/b/c/"),
            ("./", "http://a/b/c/"),
            ("..", "http://a/b/"),
            ("../", "http://a/b/"),
            ("../g", "http://a/b/g"),
            ("../..", "http://a/"),
            ("../../", "http://a/"),
            ("../../g", "http://a/g"),
            ("../../../g", "http://a/g"),
            ("../../../../g", "http://a/g"),
            ("/./g", "http://a/g"),
            ("/../g", "http://a/g"),
            ("g.", "http://a/b/c/g."),
            (".g", "http://a/b/c/.g"),
            ("g..", "http://a/b/c/g.."),
            ("..g", "http://a/b/c/..g"),
            ("./../g", "http://a/b/g"),
            ("./g/.", "http://a/b/c/g/"),
            ("g/./h", "http://a/b/c/g/h"),
            ("g/../h", "http://a/b/c/h"),
            ("g;x=1/./y", "http://a/b/c/g;x=1/y"),
            ("g;x=1/../y", "http://a/b/c/y"),
            ("g?y/./x", "http://a/b/c/g?y/./x"),
            ("g?y/../x", "http://a/b/c/g?y/../x"),
            ("g#s/./x", "http://a/b/c/g#s/./x"),
            ("g#s/../x", "http://a/b/c/g#s/../x"),
            ("http:g", "http:g"),
        ] {
            assert_eq!(
                resolve("http://a/b/c/d;p?q", reference).unwrap(),
                expected,
                "{reference}"
            );
        }
    }

    #[test]
    fn relative_bases_keep_their_document_context() {
        for (base, reference, expected) in [
            ("../library/", "../selected/", "../selected/"),
            ("../library/", "../../selected/", "../../selected/"),
            ("library/", "../", "./"),
            ("library/", "../urn:photo", "./urn:photo"),
            ("", "b/.././/photo.jpg/..#", ".//#"),
            (".//#", "photo.jpg/.././#part", ".//#part"),
            ("/a/", "..//photo", "/.//photo"),
            ("https://a", "photo", "https://a/photo"),
            ("https://a/photo?old#fragment", "?", "https://a/photo?"),
            ("https://a/photo?old#fragment", "#", "https://a/photo?old#"),
            (
                "https://a/library/",
                "Café%20photo.jpg",
                "https://a/library/Café%20photo.jpg",
            ),
        ] {
            assert_eq!(resolve(base, reference).unwrap(), expected);
        }
    }
}
