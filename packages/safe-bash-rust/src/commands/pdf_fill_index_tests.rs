use super::*;

#[test]
fn large_form_updates_have_linear_parser_work() {
    for hierarchical in [false, true] {
        for count in [1000, 100] {
            for updates in [50, count] {
                let mut objects = Objects::new(b"", &Default::default());
                let mut bodies: BTreeMap<_, _> = (0..count)
                .map(|i| {
                    (
                        (i + 1, 0),
                        format!("<< /Type /Annot /Subtype /Widget /FT /Btn /T (check{i}) /F 4 /Ff 0 /P 10000 0 R /Rect [10 10 30 30] /V /Off /AS /Off /AP << /N << /Off 10001 0 R /0 10002 0 R >> >> >>").into_bytes(),
                    )
                })
                .collect();
                let fields = if hierarchical {
                    bodies.insert(
                        (count + 1, 0),
                        format!(
                            "<< /T (group) /FT /Btn /Kids [{}] >>",
                            (1..=count).map(|i| format!("{i} 0 R ")).collect::<String>()
                        )
                        .into_bytes(),
                    );
                    vec![Value::Ref((count + 1, 0))]
                } else {
                    (1..=count).map(|i| Value::Ref((i, 0))).collect()
                };
                let mut fill = Fill {
                    objects: &mut objects,
                    values: BTreeMap::new(),
                    bodies: &mut bodies,
                    next: 10003,
                    remaining: 16 * 1024 * 1024,
                    mode: None,
                    font: None,
                    default_da: String::new(),
                    default_dr: None,
                    rich_text: false,
                    defer_appearances: false,
                };
                let mut cat = vec![(
                    b"AcroForm".as_slice().into(),
                    Value::Dict(vec![(b"Fields".as_slice().into(), Value::Array(fields))]),
                )];
                let before = fill.objects.tokens.remaining;
                fill.fill(
                    &mut cat,
                    (0..updates)
                        .map(|i| {
                            (
                                format!("{}check{i}", if hierarchical { "group." } else { "" }),
                                Input::Text("0".into()),
                            )
                        })
                        .collect(),
                )
                .unwrap();
                let spent = before - fill.objects.tokens.remaining;
                assert!(
                    spent <= 100 * (count + updates),
                    "{count} fields, {updates} updates used {spent} tokens"
                );
                for i in 0..count {
                    let (_, field) = fill.resolve(&Value::Ref((i + 1, 0))).unwrap();
                    let expected = if i < updates { "0" } else { "Off" };
                    assert_eq!(text(field.get(b"V").unwrap()).as_deref(), Some(expected));
                    assert_eq!(text(field.get(b"AS").unwrap()).as_deref(), Some(expected));
                }
            }
        }
    }
}

#[test]
fn indexed_updates_preserve_alias_order_duplicates_direct_children_and_new_fields() {
    let mut objects = Objects::new(b"", &Default::default());
    let mut bodies = [
        (1, "<< /T (group) /FT /Btn /Kids 2 0 R >>"),
        (2, "[3 0 R 4 0 R << /T (direct) /V /Off /AS /Off >>]"),
        (3, "<< /T (a) /V /Off /AS /Off /Kids [7 0 R 8 0 R] >>"),
        (4, "<< /T (a) /V /Off /AS /Off >>"),
        (5, "<< /T (other) /FT /Btn /Kids [3 0 R] >>"),
        (
            7,
            "<< /Subtype /Widget /AS /Off /AP << /N << /Off 9 0 R /0 10 0 R >> >> >>",
        ),
        (
            8,
            "<< /Subtype /Widget /AS /Off /AP << /N << /Off 9 0 R /0 10 0 R >> >> >>",
        ),
    ]
    .into_iter()
    .map(|(id, body)| ((id, 0), body.as_bytes().to_vec()))
    .collect();
    let mut fill = Fill {
        objects: &mut objects,
        values: BTreeMap::new(),
        bodies: &mut bodies,
        next: 11,
        remaining: 1024 * 1024,
        mode: None,
        font: None,
        default_da: String::new(),
        default_dr: None,
        rich_text: false,
        defer_appearances: false,
    };
    let mut cat = vec![(
        b"AcroForm".as_slice().into(),
        Value::Dict(vec![(
            b"Fields".as_slice().into(),
            Value::Array(vec![Value::Ref((1, 0)), Value::Ref((5, 0))]),
        )]),
    )];
    fill.fill(
        &mut cat,
        vec![
            ("group.a".into(), Input::Check(true)),
            ("other.a".into(), Input::Check(false)),
            ("group.a".into(), Input::Text("0".into())),
            ("group.direct".into(), Input::Check(true)),
            ("group.direct".into(), Input::Text("false".into())),
            ("new".into(), Input::Text("first".into())),
            ("new".into(), Input::Check(true)),
            ("new".into(), Input::Text("0".into())),
        ],
    )
    .unwrap();
    for id in [3, 4, 7, 8] {
        let (_, field) = fill.resolve(&Value::Ref((id, 0))).unwrap();
        assert_eq!(text(field.get(b"AS").unwrap()).as_deref(), Some("0"));
        if id < 7 {
            assert_eq!(text(field.get(b"V").unwrap()).as_deref(), Some("0"));
        }
    }
    let (_, Value::Array(kids)) = fill.resolve(&Value::Ref((2, 0))).unwrap() else {
        panic!("kids")
    };
    let (_, direct) = fill.resolve(&kids[2]).unwrap();
    assert_eq!(text(direct.get(b"V").unwrap()).as_deref(), Some("false"));
    let (_, form) = fill.resolve(get(&cat, b"AcroForm").unwrap()).unwrap();
    let (_, Value::Array(fields)) = fill.resolve(form.get(b"Fields").unwrap()).unwrap() else {
        panic!("fields")
    };
    assert_eq!(fields.len(), 3);
    let (_, added) = fill.resolve(&fields[2]).unwrap();
    assert_eq!(text(added.get(b"T").unwrap()).as_deref(), Some("new"));
    assert_eq!(text(added.get(b"FT").unwrap()).as_deref(), Some("Btn"));
    assert_eq!(text(added.get(b"V").unwrap()).as_deref(), Some("0"));
}

#[test]
fn field_index_keeps_memory_tokens_and_depth_bounded() {
    let mut objects = Objects::new(b"", &Default::default());
    let mut bodies = BTreeMap::new();
    let mut fill = Fill {
        objects: &mut objects,
        values: BTreeMap::new(),
        bodies: &mut bodies,
        next: 100,
        remaining: 1024 * 1024,
        mode: None,
        font: None,
        default_da: String::new(),
        default_dr: None,
        rich_text: false,
        defer_appearances: false,
    };
    let mut index = BTreeMap::new();
    let mut direct = Value::Dict(vec![(
        b"T".as_slice().into(),
        pdf_string::encode(&"x".repeat(4096)),
    )]);
    fill.objects.tokens.memory = Some(crate::budget::alloc::AllocationGuard::new(1024).scope());
    assert_eq!(
        fill.field(
            &mut direct,
            &Attributes::default(),
            &mut FieldEdit::Index(&mut index),
            &mut BTreeSet::new(),
            0
        )
        .unwrap_err(),
        super::super::WORKING_MEMORY_LIMIT
    );
    assert!(index.is_empty());
    assert_eq!(fill.next, 100);
    fill.objects.tokens = Tokens::new(0);
    assert!(
        fill.field(
            &mut direct,
            &Attributes::default(),
            &mut FieldEdit::Index(&mut index),
            &mut BTreeSet::new(),
            0
        )
        .is_err()
    );
    assert!(fill.objects.tokens.exceeded);
    assert!(index.is_empty());
    fill.objects.tokens = Tokens::new(10000);
    for i in 1..=66 {
        fill.bodies.insert(
            (i, 0),
            format!("<< /T (nested) /Kids [{} 0 R] >>", i + 1).into_bytes(),
        );
    }
    assert_eq!(
        fill.field(
            &mut Value::Ref((1, 0)),
            &Attributes::default(),
            &mut FieldEdit::Index(&mut index),
            &mut BTreeSet::new(),
            0
        )
        .unwrap_err(),
        "PDF form field depth limit exceeded"
    );
    fill.bodies
        .insert((1, 0), b"<< /T (cycle) /Kids [1 0 R] >>".to_vec());
    assert!(
        !fill
            .field(
                &mut Value::Ref((1, 0)),
                &Attributes::default(),
                &mut FieldEdit::Index(&mut index),
                &mut BTreeSet::new(),
                0
            )
            .unwrap()
    );
    assert!(index.is_empty());
}
