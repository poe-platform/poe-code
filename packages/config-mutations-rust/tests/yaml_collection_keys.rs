use config_mutations_rust::{value::Value, yaml};

#[test]
fn collection_keys_preserve_descendant_anchors() {
    // Retained key strings from yaml 2.9.0; the collection's own anchor is omitted.
    for (source, key) in [
        ("[&a x]: y\n", "[ &a x ]"),
        ("{&a x: &b z}: y\n", "{ &a x: &b z }"),
        ("[&a [x], *a]: y\n", "[ &a [ x ], *a ]"),
        ("[&a {x: z}, *a]: y\n", "[ &a { x: z }, *a ]"),
        ("? &root [&a x]\n: y\n", "[ &a x ]"),
        ("? &root {&a x: &b z}\n: y\n", "{ &a x: &b z }"),
        ("[&a !!str x]: y\n", "[ &a !!str x ]"),
        ("[&a x, &a z, *a]: y\n", "[ &a x, &a z, *a ]"),
        ("? - &a x\n  - *a\n: y\n", "[ &a x, *a ]"),
        ("[&a {}, &b []]: y\n", "[ &a {}, &b [] ]"),
        ("{x: [&a z, *a]}: y\n", "{ x: [ &a z, *a ] }"),
        ("[x]: y\n", "[ x ]"),
    ] {
        let parsed = yaml::parse(&source.encode_utf16().collect::<Vec<_>>(), None).unwrap();
        assert_eq!(
            parsed.value,
            Value::Object(vec![(
                key.encode_utf16().collect(),
                Value::String("y".encode_utf16().collect()),
            )]),
            "{source}"
        );
    }
}

#[test]
fn alias_keys_keep_their_existing_coercion() {
    for (source, key) in [
        ("base: &a x\n[*a]: y\n", "[ *a ]"),
        ("base: &a [x]\n*a : y\n", "*a"),
        ("base: &a {x: z}\n*a : y\n", "*a"),
        ("base: &a x\n*a : y\n", "x"),
    ] {
        let parsed = yaml::parse(&source.encode_utf16().collect::<Vec<_>>(), None).unwrap();
        assert_eq!(
            parsed.value.get(key),
            Some(&Value::String("y".encode_utf16().collect())),
            "{source}"
        );
    }
}
