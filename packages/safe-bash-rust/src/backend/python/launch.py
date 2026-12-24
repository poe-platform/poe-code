# WASI libc starts at /. Enter the supplied virtual cwd before running user code.
def _run():
    import os
    import sys

    cwd, command, *args = sys.argv[1:]
    os.chdir(cwd)
    sys.orig_argv = [command, *args]
    namespace = sys.modules['__main__'].__dict__
    del namespace['_run']
    filename = '<stdin>'
    source = None
    if args and args[0] == '-c':
        if len(args) < 2:
            print(command + ': argument expected for -c', file=sys.stderr)
            sys.exit(2)
        source, filename = args[1], '<string>'
        sys.argv = ['-c', *args[2:]]
    elif not args or args[0] == '-':
        sys.argv = args or ['']
    elif args[0].startswith('-'):
        print(command + ': native Python supports -c, script files, and stdin', file=sys.stderr)
        sys.exit(2)
    else:
        sys.argv = args
        filename = os.path.abspath(args[0])
        sys.path[0] = os.path.dirname(filename)
        try:
            with open(filename, 'rb') as file:
                source = file.read()
        except OSError as error:
            print(command + ": can't open file '" + filename + "': [Errno " + str(error.errno) + '] ' + error.strerror, file=sys.stderr)
            sys.exit(2)
    if filename != '<string>':
        namespace['__file__'] = filename
        namespace['__cached__'] = None
    try:
        if source is None:
            source = sys.stdin.buffer.read()
        exec(compile(source, filename, 'exec'), namespace)
    except SystemExit:
        raise
    except BaseException as error:
        error.__traceback__ = error.__traceback__.tb_next
        sys.excepthook(type(error), error, error.__traceback__)
        sys.exit(1)

_run()
