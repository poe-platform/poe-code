import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "declare -z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "declare +z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "declare: +z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "declare -iz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "declare -xz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "declare -x x=value; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "declare -i x=value; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "declare -fz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "declare --bad x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "declare: --: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "declare -$'\\xff' x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": [100, 101, 99, 108, 97, 114, 101, 58, 32, 45, 255, 58, 32, 105, 110, 118, 97, 108, 105, 100, 32, 111, 112, 116, 105, 111, 110, 10, 100, 101, 99, 108, 97, 114, 101, 58, 32, 117, 115, 97, 103, 101, 58, 32, 100, 101, 99, 108, 97, 114, 101, 32, 91, 45, 97, 65, 102, 70, 103, 105, 73, 108, 110, 114, 116, 117, 120, 93, 32, 91, 110, 97, 109, 101, 91, 61, 118, 97, 108, 117, 101, 93, 32, 46, 46, 46, 93, 32, 111, 114, 32, 100, 101, 99, 108, 97, 114, 101, 32, 45, 112, 32, 91, 45, 97, 65, 102, 70, 105, 108, 110, 114, 116, 117, 120, 93, 32, 91, 110, 97, 109, 101, 32, 46, 46, 46, 93, 10], "status": 0},
  {"source": "declare -- x=value; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "typeset -z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "typeset: -z: invalid option\ntypeset: usage: typeset [-aAfFgiIlnrtux] name[=value] ... or typeset -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "typeset +z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "typeset: +z: invalid option\ntypeset: usage: typeset [-aAfFgiIlnrtux] name[=value] ... or typeset -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "typeset -iz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "typeset: -z: invalid option\ntypeset: usage: typeset [-aAfFgiIlnrtux] name[=value] ... or typeset -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "typeset -xz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "typeset: -z: invalid option\ntypeset: usage: typeset [-aAfFgiIlnrtux] name[=value] ... or typeset -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "typeset -x x=value; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "typeset -i x=value; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "typeset -fz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "typeset: -z: invalid option\ntypeset: usage: typeset [-aAfFgiIlnrtux] name[=value] ... or typeset -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "typeset --bad x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "typeset: --: invalid option\ntypeset: usage: typeset [-aAfFgiIlnrtux] name[=value] ... or typeset -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "typeset -$'\\xff' x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": [116, 121, 112, 101, 115, 101, 116, 58, 32, 45, 255, 58, 32, 105, 110, 118, 97, 108, 105, 100, 32, 111, 112, 116, 105, 111, 110, 10, 116, 121, 112, 101, 115, 101, 116, 58, 32, 117, 115, 97, 103, 101, 58, 32, 116, 121, 112, 101, 115, 101, 116, 32, 91, 45, 97, 65, 102, 70, 103, 105, 73, 108, 110, 114, 116, 117, 120, 93, 32, 110, 97, 109, 101, 91, 61, 118, 97, 108, 117, 101, 93, 32, 46, 46, 46, 32, 111, 114, 32, 116, 121, 112, 101, 115, 101, 116, 32, 45, 112, 32, 91, 45, 97, 65, 102, 70, 105, 108, 110, 114, 116, 117, 120, 93, 32, 91, 110, 97, 109, 101, 32, 46, 46, 46, 93, 10], "status": 0},
  {"source": "typeset -- x=value; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "readonly -z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "readonly: -z: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "readonly +z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "readonly: `+z': not a valid identifier\n", "status": 0},
  {"source": "readonly -iz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "readonly: -i: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "readonly -xz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "readonly: -x: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "readonly -x x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "readonly: -x: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "readonly -i x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "readonly: -i: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "readonly -fz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "readonly: -z: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "readonly --bad x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "readonly: --: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "readonly -$'\\xff' x=value; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": [114, 101, 97, 100, 111, 110, 108, 121, 58, 32, 45, 255, 58, 32, 105, 110, 118, 97, 108, 105, 100, 32, 111, 112, 116, 105, 111, 110, 10, 114, 101, 97, 100, 111, 110, 108, 121, 58, 32, 117, 115, 97, 103, 101, 58, 32, 114, 101, 97, 100, 111, 110, 108, 121, 32, 91, 45, 97, 65, 102, 93, 32, 91, 110, 97, 109, 101, 91, 61, 118, 97, 108, 117, 101, 93, 32, 46, 46, 46, 93, 32, 111, 114, 32, 114, 101, 97, 100, 111, 110, 108, 121, 32, 45, 112, 10], "status": 0},
  {"source": "readonly -- x=value; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "local -z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -z x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:2", "stderr": "local: -z: invalid option\nlocal: usage: local [option] name[=value] ...\n", "status": 0},
  {"source": "local +z x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local +z x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:2", "stderr": "local: +z: invalid option\nlocal: usage: local [option] name[=value] ...\n", "status": 0},
  {"source": "local -iz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -iz x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:2", "stderr": "local: -z: invalid option\nlocal: usage: local [option] name[=value] ...\n", "status": 0},
  {"source": "local -xz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -xz x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:2", "stderr": "local: -z: invalid option\nlocal: usage: local [option] name[=value] ...\n", "status": 0},
  {"source": "local -x x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -x x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "local -i x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -i x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "local -fz x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -fz x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:2", "stderr": "local: -z: invalid option\nlocal: usage: local [option] name[=value] ...\n", "status": 0},
  {"source": "local --bad x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local --bad x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:2", "stderr": "local: --: invalid option\nlocal: usage: local [option] name[=value] ...\n", "status": 0},
  {"source": "local -$'\\xff' x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -$'\\xff' x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:2", "stderr": [108, 111, 99, 97, 108, 58, 32, 45, 255, 58, 32, 105, 110, 118, 97, 108, 105, 100, 32, 111, 112, 116, 105, 111, 110, 10, 108, 111, 99, 97, 108, 58, 32, 117, 115, 97, 103, 101, 58, 32, 108, 111, 99, 97, 108, 32, 91, 111, 112, 116, 105, 111, 110, 93, 32, 110, 97, 109, 101, 91, 61, 118, 97, 108, 117, 101, 93, 32, 46, 46, 46, 10], "status": 0},
  {"source": "local -- x=value; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "local: can only be used in a function\n", "status": 0},
  {"source": "f(){ local -- x=value; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -af f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -a: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -Af f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -A: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fa f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -a: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fA f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -A: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -if f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -i: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fi f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -i: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -nf f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -n: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fn f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "declare: -n: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -pf f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "f () \n{ \n    :\n}\nstatus:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -f +a f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -f +A f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare +f f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare +F f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -f +f f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -F +F f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; typeset -af f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -a: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -Af f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -A: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -fa f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -a: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -fA f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -A: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -if f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -i: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -fi f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -i: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -nf f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -n: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -fn f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "typeset: -n: invalid option\n", "status": 0},
  {"source": "f(){ :; }; typeset -pf f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "f () \n{ \n    :\n}\nstatus:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; typeset -f +a f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; typeset -f +A f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; typeset +f f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; typeset +F f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; typeset -f +f f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; typeset -F +F f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -af f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -a: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -Af f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -A: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fa f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -a: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fA f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -A: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -if f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -i: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fi f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -i: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -nf f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -n: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fn f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:1|declare -f f\n", "stderr": "local: -n: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -pf f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "f () \n{ \n    :\n}\nstatus:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -f +a f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -f +A f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local +f f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local +F f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -f +f f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -F +F f; printf \"status:%s|\" \"$?\"; declare -pF f; }; g", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -af f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -fr f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -Af f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -fr f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -fa f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -fr f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -fA f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -fr f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -if f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:2|declare -f f\n", "stderr": "readonly: -i: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "f(){ :; }; readonly -fi f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:2|declare -f f\n", "stderr": "readonly: -i: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "f(){ :; }; readonly -nf f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -fn f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -f f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -pf f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:0|declare -fr f\n", "stderr": "", "status": 0},
  {"source": "f(){ :; }; readonly -f +a f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -fr f\n", "stderr": "readonly: +a: not a function\n", "status": 0},
  {"source": "f(){ :; }; readonly -f +A f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -fr f\n", "stderr": "readonly: +A: not a function\n", "status": 0},
  {"source": "f(){ :; }; readonly +f f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "readonly: `+f': not a valid identifier\n", "status": 0},
  {"source": "f(){ :; }; readonly +F f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -f f\n", "stderr": "readonly: `+F': not a valid identifier\n", "status": 0},
  {"source": "f(){ :; }; readonly -f +f f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:1|declare -fr f\n", "stderr": "readonly: +f: not a function\n", "status": 0},
  {"source": "f(){ :; }; readonly -F +F f; printf \"status:%s|\" \"$?\"; declare -pF f", "stdout": "status:2|declare -f f\n", "stderr": "readonly: -F: invalid option\nreadonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n", "status": 0},
  {"source": "declare -z x=value 2>&-; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "", "status": 0},
  {"source": "readonly -z x=value 2>&-; printf \"after:%s\" \"$?\"", "stdout": "after:2", "stderr": "", "status": 0},
  {"source": "declare -z x=value 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf \"after:%s\" \"$?\"", "stdout": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\nafter:0", "stderr": "", "status": 0},
  {"source": "set -o pipefail; declare -z x=value 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf \"after:%s\" \"$?\"", "stdout": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\nafter:2", "stderr": "", "status": 0},
  {"source": "! declare -z; printf \"after:%s\" \"$?\"", "stdout": "after:0", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "set -e; declare -z; printf bad", "stdout": "", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 2},
  {"source": "f(){ local +f x; printf \"after:%s\" \"$?\"; }; f", "stdout": "after:0", "stderr": "", "status": 0},
  {"source": "x=old; x=new declare -xz x=changed; printf \"%s|%s\" \"$?\" \"$x\"", "stdout": "2|old", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "readonly -n x=value; declare -p x", "stdout": "declare -- x=\"value\"\n", "stderr": "", "status": 0},
  {"source": "declare -- -z; printf \"after:%s\" \"$?\"", "stdout": "after:1", "stderr": "declare: `-z': not a valid identifier\n", "status": 0},
  {"source": "trap 'printf \"error:%s|\" \"$?\"' ERR; declare -z; printf \"after:%s\" \"$?\"", "stdout": "error:2|after:2", "stderr": "declare: -z: invalid option\ndeclare: usage: declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]\n", "status": 0},
  {"source": "f(){ :; }; declare -f f missing; printf \"status:%s\" \"$?\"", "stdout": "f () \n{ \n    :\n}\nstatus:1", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -f f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "f () \n{ \n    :\n}\nstatus:1", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -F f missing; printf \"status:%s\" \"$?\"", "stdout": "f\nstatus:1", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -F f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "f\nstatus:1", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -f +n f missing; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -f +n f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:1", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -fi +i f missing; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "declare: -i: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fi +i f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:1", "stderr": "local: -i: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fa +a f missing; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "declare: -a: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fa +a f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:1", "stderr": "local: -a: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fan f missing; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "declare: -n: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fan f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:1", "stderr": "local: -n: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fAa f missing; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "declare: -A: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fAa f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:1", "stderr": "local: -A: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fiA f missing; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "declare: -i: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fiA f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:1", "stderr": "local: -i: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -fanp f missing; printf \"status:%s\" \"$?\"", "stdout": "f () \n{ \n    :\n}\nstatus:1", "stderr": "declare: missing: not found\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -fanp f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "f () \n{ \n    :\n}\nstatus:1", "stderr": "local: missing: not found\n", "status": 0},
  {"source": "f(){ :; }; declare -finA f missing; printf \"status:%s\" \"$?\"", "stdout": "status:1", "stderr": "declare: -n: invalid option\n", "status": 0},
  {"source": "g(){ f(){ :; }; local -finA f missing; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:1", "stderr": "local: -n: invalid option\n", "status": 0},
  {"source": "f(){ :; }; declare -af; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -af; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -Af; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -Af; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -nf; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -nf; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -if; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -if; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -af -x; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -af -x; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -af -p; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -af -p; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -f; printf \"status:%s\" \"$?\"", "stdout": "f () \n{ \n    :\n}\nstatus:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -f; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -F; printf \"status:%s\" \"$?\"", "stdout": "declare -f f\nstatus:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -F; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "f(){ :; }; declare -nf -p; printf \"status:%s\" \"$?\"", "stdout": "status:0", "stderr": "", "status": 0},
  {"source": "g(){ f(){ :; }; local -nf -p; printf \"status:%s\" \"$?\"; }; g", "stdout": "status:0", "stderr": "", "status": 0},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`declaration options ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.deepEqual(typeof fixture.stderr === 'string' ? new TextDecoder().decode(execution.result.stderr) : Array.from(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

test('rejected function attributes cannot resume as an attribute mutation', async () => {
  const source = 'f(){ :; }; declare -anrf f; printf "status:%s" "$?"';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'after-command' && event.offset === source.indexOf('declare')) break;
    }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.equal(state.frames.at(-1).kind, 'declaration');
    assert.equal(state.frames.at(-1).phase, 'finish');
    for (const mutation of ['status', 'continue', 'array', 'nameref']) {
      const saved = JSON.parse(snapshot), frame = saved.frames.at(-1);
      if (mutation === 'status') frame.status = 0;
      if (mutation === 'continue') { frame.phase = 'function'; frame.index = 2; }
      if (mutation === 'array') frame.arrayKind = null;
      if (mutation === 'nameref') frame.namerefSet = false;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i, mutation);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    await execution.run();
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'declare: -n: invalid option\n');
    assert.equal(JSON.parse(execution.snapshot()).functions[0].readonly, false);
  } finally { await fs.destroy(); }
});

test('declaration flag scanning retains its work budget across recovery', async () => {
  const source = 'declare -xxxxxxxxz x=value';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 50; count++) if ((await execution.step()).kind === 'before-dispatch') break;
    const state = JSON.parse(execution.snapshot()); state.limits.maxPatternSteps = state.patternSteps;
    execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands, limits: { maxPatternSteps: 1000000 } });
    assert.equal(JSON.parse(execution.snapshot()).limits.maxPatternSteps, state.patternSteps);
    await assert.rejects(execution.run(), /work limit|pattern.*limit/i);
    assert.equal(execution.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});
