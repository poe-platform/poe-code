use safe_bash_rust::Shell;

#[test]
fn bc_function_literals_use_the_input_base_at_call_entry() {
    // Recorded GNU bc results, including nested calls and argument side effects.
    for (program, expected) in [
        ("define f(){ibase=2;return(10)}\nibase=16;f()", "16\n"),
        ("define f(){ibase=2;return(10)}\nf();10;f()", "10\n2\n2\n"),
        ("define f(){ibase=2;return(10.1)}\nf();10.1", "10.1\n2.5\n"),
        (
            "define g(){ibase=8;return(10)}\ndefine f(){ibase=2;return(g()+10)}\nf();10",
            "12\n8\n",
        ),
        ("define f(x){return(10)}\nf(ibase=2);10", "2\n2\n"),
        (
            "define g(x){return(x+10)}\ndefine f(){ibase=2;return(g(10)+10)}\nf();10",
            "22\n2\n",
        ),
        (
            "define f(n){if(n==0)return(10);ibase=2;return(f(n-1)+10)}\nf(2);10",
            "14\n2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf %s '{program}\n' | bc"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
    }
}
