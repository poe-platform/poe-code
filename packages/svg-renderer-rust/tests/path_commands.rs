use svg_renderer_rust::{PathSegment, visit_path};

#[test]
fn commands_resolve_relative_points_without_rewriting_arc_parameters() {
    let source = "m1,2h3v4a-3,4 25 10 5,6z";
    let mut remaining = source.len() + 15;
    let mut commands = Vec::new();
    visit_path(source, &mut remaining, |command, remaining| {
        *remaining = remaining.checked_sub(3).ok_or("callback budget")?;
        commands.push(command);
        Ok(())
    })
    .unwrap();
    assert_eq!(remaining, 0);
    assert_eq!(commands.len(), 5);
    assert!(matches!(commands[0], PathSegment::Move((1., 2.))));
    assert!(matches!(
        commands[1],
        PathSegment::Line([(1., 2.), (4., 2.)])
    ));
    assert!(matches!(
        commands[2],
        PathSegment::Line([(4., 2.), (4., 6.)])
    ));
    assert!(matches!(
        commands[3],
        PathSegment::Arc([(4., 6.), (9., 12.)], (-3., 4.), 25., [true, false])
    ));
    assert!(matches!(commands[4], PathSegment::Close));
}

#[test]
fn command_visiting_preserves_syntax_and_caller_budget_failures() {
    let source = "M0,0A10,10 0 3 1 20,0";
    let mut remaining = source.len() - 1;
    assert!(visit_path(source, &mut remaining, |_, _| panic!("unpaid callback")).is_err());
    assert!(visit_path(source, &mut 1000, |_, _| Ok(())).is_err());
    assert_eq!(
        visit_path("M0,0L1,1", &mut 1000, |_, _| Err("callback budget")),
        Err("callback budget")
    );
}
