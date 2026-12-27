import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "declare -l x=AbC; declare -p x",
    "stdout": "declare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=AbC; declare -l x; declare -p x; x+=DeF; declare -p x",
    "stdout": "declare -l x=\"AbC\"\ndeclare -l x=\"abcdef\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF; declare -p x",
    "stdout": "declare -l x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -al a=(AbC DeF); a[0]+=GhI; declare -p a",
    "stdout": "declare -al a=([0]=\"abcghi\" [1]=\"def\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Al a=([Key]=AbC [Other]=DeF); a[Key]+=GhI; declare -p a",
    "stdout": "declare -Al a=([Key]=\"abcghi\" [Other]=\"def\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; declare +l x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; read x <<<DeF; declare -p x",
    "stdout": "declare -l x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; printf -v x %s DeF; declare -p x",
    "stdout": "declare -l x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; for x in DeF; do :; done; declare -p x",
    "stdout": "declare -l x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x; : \"${x:=AbC}\"; declare -p x",
    "stdout": "declare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; declare -n r=x; r=DeF; declare -p x r",
    "stdout": "declare -l x=\"def\"\ndeclare -n r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local -I x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -l x=\"def\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local x; declare -g x=DeF; }; f; declare -p x",
    "stdout": "declare -l x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; (x=DeF; declare -p x); declare -p x",
    "stdout": "declare -l x=\"def\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF eval 'declare -p x'; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "l|declare -l x='abc'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; unset x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; declare -p x",
    "stdout": "declare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=AbC; declare -u x; declare -p x; x+=DeF; declare -p x",
    "stdout": "declare -u x=\"AbC\"\ndeclare -u x=\"ABCDEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF; declare -p x",
    "stdout": "declare -u x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -au a=(AbC DeF); a[0]+=GhI; declare -p a",
    "stdout": "declare -au a=([0]=\"ABCGHI\" [1]=\"DEF\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Au a=([Key]=AbC [Other]=DeF); a[Key]+=GhI; declare -p a",
    "stdout": "declare -Au a=([Key]=\"ABCGHI\" [Other]=\"DEF\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; declare +u x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; read x <<<DeF; declare -p x",
    "stdout": "declare -u x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; printf -v x %s DeF; declare -p x",
    "stdout": "declare -u x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; for x in DeF; do :; done; declare -p x",
    "stdout": "declare -u x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x; : \"${x:=AbC}\"; declare -p x",
    "stdout": "declare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; declare -n r=x; r=DeF; declare -p x r",
    "stdout": "declare -u x=\"DEF\"\ndeclare -n r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local -I x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -u x=\"DEF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local x; declare -g x=DeF; }; f; declare -p x",
    "stdout": "declare -u x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; (x=DeF; declare -p x); declare -p x",
    "stdout": "declare -u x=\"DEF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF eval 'declare -p x'; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "u|declare -u x='ABC'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; unset x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=AbC; declare -lu x; declare -p x; x+=DeF; declare -p x",
    "stdout": "declare -- x=\"AbC\"\ndeclare -- x=\"AbCDeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -alu a=(AbC DeF); a[0]+=GhI; declare -p a",
    "stdout": "declare -a a=([0]=\"AbCGhI\" [1]=\"DeF\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Alu a=([Key]=AbC [Other]=DeF); a[Key]+=GhI; declare -p a",
    "stdout": "declare -A a=([Key]=\"AbCGhI\" [Other]=\"DeF\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; declare +lu x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; read x <<<DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; printf -v x %s DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; for x in DeF; do :; done; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x; : \"${x:=AbC}\"; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; declare -n r=x; r=DeF; declare -p x r",
    "stdout": "declare -- x=\"DeF\"\ndeclare -n r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; f() { local x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; f() { local -I x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; f() { local x; declare -g x=DeF; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; (x=DeF; declare -p x); declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; x=DeF eval 'declare -p x'; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "|x='AbC'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -lu x=AbC; unset x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=AbC; declare -ul x; declare -p x; x+=DeF; declare -p x",
    "stdout": "declare -- x=\"AbC\"\ndeclare -- x=\"AbCDeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -aul a=(AbC DeF); a[0]+=GhI; declare -p a",
    "stdout": "declare -a a=([0]=\"AbCGhI\" [1]=\"DeF\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Aul a=([Key]=AbC [Other]=DeF); a[Key]+=GhI; declare -p a",
    "stdout": "declare -A a=([Key]=\"AbCGhI\" [Other]=\"DeF\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; declare +ul x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; read x <<<DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; printf -v x %s DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; for x in DeF; do :; done; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x; : \"${x:=AbC}\"; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; declare -n r=x; r=DeF; declare -p x r",
    "stdout": "declare -- x=\"DeF\"\ndeclare -n r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; f() { local x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; f() { local -I x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; f() { local x; declare -g x=DeF; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; (x=DeF; declare -p x); declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; x=DeF eval 'declare -p x'; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; printf \"%s|%s\" \"${x@a}\" \"${x@A}\"",
    "stdout": "|x='AbC'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ul x=AbC; unset x; x=DeF; declare -p x",
    "stdout": "declare -- x=\"DeF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fl f; declare -pF f; declare -f +l f; declare -pF f",
    "stdout": "declare -fl f\ndeclare -f f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fl f; declare -fu f; declare -pF f",
    "stdout": "declare -fu f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fl f; declare -fl; declare -F",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fl f\ndeclare -fl f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fl f; f() { printf AbC; }; f; declare -pF f",
    "stdout": "AbCdeclare -fl f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; declare -u x; x=DeF; declare -p x",
    "stdout": "declare -u x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; declare +u x; x=DeF; declare -p x",
    "stdout": "declare -l x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l +l x=AbC; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare +l -l x=AbC; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; export x=DeF; declare -p x; export -p | while read -r row; do case $row in *\" x=\"*) printf \"%s\\n\" \"$row\";; esac; done",
    "stdout": "declare -xl x=\"def\"\ndeclare -xl x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; readonly x=DeF; declare -p x",
    "stdout": "declare -rl x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; typeset -t x; x=DeF; declare -p x",
    "stdout": "declare -tl x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -il x=2; x+=3; declare -p x",
    "stdout": "declare -il x=\"5\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=0; ((x+=3)); declare -p x",
    "stdout": "declare -l x=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; mapfile -t x <<<DeF; declare -p x",
    "stdout": "declare -al x=([0]=\"def\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -al x=(AbC DeF); read -a x <<<\"GhI JkL\"; declare -p x",
    "stdout": "declare -al x=([0]=\"ghi\" [1]=\"jkl\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; getopts a x -a; declare -p x",
    "stdout": "declare -l x=\"a\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF printf \"value:%s\" \"$x\"; declare -p x",
    "stdout": "value:abcdeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF declare -p x; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF declare -l x=GhI; declare -p x",
    "stdout": "declare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { declare -p x; }; x=DeF f; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local -u x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -u x=\"DEF\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local x=DeF; declare -gu x=GhI; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -u x=\"GHI\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local x=DeF; declare -gt x; }; f; declare -p x",
    "stdout": "declare -tl x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local x=DeF; declare -gx x; }; f; declare -p x",
    "stdout": "declare -xl x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local -I x; unset x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; shopt -s localvar_inherit; f() { local x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -l x=\"def\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; { x=DeF; declare -p x; } | while IFS= read -r row; do printf \"%s\\n\" \"$row\"; done; declare -p x",
    "stdout": "declare -l x=\"def\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; { x=DeF; declare -p x; } & wait; declare -p x",
    "stdout": "declare -l x=\"def\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; value=$(x=DeF; declare -p x); printf \"%s\\n\" \"$value\"; declare -p x",
    "stdout": "declare -l x=\"def\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l __proto__=AbC constructor=DeF; declare -p __proto__ constructor",
    "stdout": "declare -l __proto__=\"abc\"\ndeclare -l constructor=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -al x=([2]=AbC [4]=DeF); printf \"%s|%s\" \"${x[@]@a}\" \"${x[@]@A}\"",
    "stdout": "al|aldeclare|-alx=([2]=\"abc\" [4]=\"def\")|",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Al x=([Key]=AbC); printf \"%s|%s\" \"${x[@]@a}\" \"${x[@]@A}\"",
    "stdout": "Al|declare-Al|x=([Key]=\"abc\" )",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; declare -n r=x; declare -u r=DeF; declare -p x r",
    "stdout": "declare -u x=\"DEF\"\ndeclare -n r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -nl r=x; r=DeF; declare -p x r",
    "stdout": "declare -- x=\"DeF\"\ndeclare -nl r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fl f; printf \"status:%s\" \"$?\"",
    "stdout": "status:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; printf \"%s|%s\" \"${!x@a}\" \"${x@a}\"",
    "stdout": "|l",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; declare -l",
    "stdout": "declare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; value=$(declare +l); printf \"%s\" \"${value##*$'\\n'x=}\"",
    "stdout": "abc",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fu f; declare -pF f; declare -f +u f; declare -pF f",
    "stdout": "declare -fu f\ndeclare -f f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fu f; declare -fl f; declare -pF f",
    "stdout": "declare -fl f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fu f; declare -fu; declare -F",
    "stdout": "f () \n{ \n    :\n}\ndeclare -fu f\ndeclare -fu f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { :; }; declare -fu f; f() { printf AbC; }; f; declare -pF f",
    "stdout": "AbCdeclare -fu f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; declare -l x; x=DeF; declare -p x",
    "stdout": "declare -l x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; declare +l x; x=DeF; declare -p x",
    "stdout": "declare -u x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u +u x=AbC; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare +u -u x=AbC; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; export x=DeF; declare -p x; export -p | while read -r row; do case $row in *\" x=\"*) printf \"%s\\n\" \"$row\";; esac; done",
    "stdout": "declare -xu x=\"DEF\"\ndeclare -xu x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; readonly x=DeF; declare -p x",
    "stdout": "declare -ru x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; typeset -t x; x=DeF; declare -p x",
    "stdout": "declare -tu x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -iu x=2; x+=3; declare -p x",
    "stdout": "declare -iu x=\"5\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=0; ((x+=3)); declare -p x",
    "stdout": "declare -u x=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; mapfile -t x <<<DeF; declare -p x",
    "stdout": "declare -au x=([0]=\"DEF\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -au x=(AbC DeF); read -a x <<<\"GhI JkL\"; declare -p x",
    "stdout": "declare -au x=([0]=\"GHI\" [1]=\"JKL\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; getopts a x -a; declare -p x",
    "stdout": "declare -u x=\"A\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF printf \"value:%s\" \"$x\"; declare -p x",
    "stdout": "value:ABCdeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF declare -p x; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF declare -u x=GhI; declare -p x",
    "stdout": "declare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { declare -p x; }; x=DeF f; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local -l x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -l x=\"def\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local x=DeF; declare -gl x=GhI; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -l x=\"ghi\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local x=DeF; declare -gt x; }; f; declare -p x",
    "stdout": "declare -tu x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local x=DeF; declare -gx x; }; f; declare -p x",
    "stdout": "declare -xu x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local -I x; unset x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"DeF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; shopt -s localvar_inherit; f() { local x; x=DeF; declare -p x; }; f; declare -p x",
    "stdout": "declare -u x=\"DEF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; { x=DeF; declare -p x; } | while IFS= read -r row; do printf \"%s\\n\" \"$row\"; done; declare -p x",
    "stdout": "declare -u x=\"DEF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; { x=DeF; declare -p x; } & wait; declare -p x",
    "stdout": "declare -u x=\"DEF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; value=$(x=DeF; declare -p x); printf \"%s\\n\" \"$value\"; declare -p x",
    "stdout": "declare -u x=\"DEF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u __proto__=AbC constructor=DeF; declare -p __proto__ constructor",
    "stdout": "declare -u __proto__=\"ABC\"\ndeclare -u constructor=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -au x=([2]=AbC [4]=DeF); printf \"%s|%s\" \"${x[@]@a}\" \"${x[@]@A}\"",
    "stdout": "au|audeclare|-aux=([2]=\"ABC\" [4]=\"DEF\")|",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Au x=([Key]=AbC); printf \"%s|%s\" \"${x[@]@a}\" \"${x[@]@A}\"",
    "stdout": "Au|declare-Au|x=([Key]=\"ABC\" )",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; declare -n r=x; declare -l r=DeF; declare -p x r",
    "stdout": "declare -l x=\"def\"\ndeclare -n r=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -nu r=x; r=DeF; declare -p x r",
    "stdout": "declare -nu r=\"X\"\n",
    "stderr": "declare: x: not found\n",
    "status": 1
  },
  {
    "source": "f() { :; }; declare -fu f; printf \"status:%s\" \"$?\"",
    "stdout": "status:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; printf \"%s|%s\" \"${!x@a}\" \"${x@a}\"",
    "stdout": "|u",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; declare -u",
    "stdout": "declare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; value=$(declare +u); printf \"%s\" \"${value##*$'\\n'x=}\"",
    "stdout": "ABC",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -l x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; declare -p x",
    "stdout": "declare -l x=$'\\303\\211cole stra\\303\\237e \\316\\261\\316\\262'\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -l x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; x+='\u00d6\u00c7\u03a3'; printf '%s' \"$x\"",
    "stdout": "\u00c9cole stra\u00dfe \u03b1\u03b2\u00d6\u00c7\u03a3",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -l x; read x <<<'\u00c9cole Stra\u00dfe \u03b1\u03b2'; printf '%s' \"$x\"",
    "stdout": "\u00c9cole stra\u00dfe \u03b1\u03b2",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -l x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; declare -p x",
    "stdout": "declare -l x=\"\u00e9cole stra\u00dfe \u03b1\u03b2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -l x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; x+='\u00d6\u00c7\u03a3'; printf '%s' \"$x\"",
    "stdout": "\u00e9cole stra\u00dfe \u03b1\u03b2\u00f6\u00e7\u03c3",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -l x; read x <<<'\u00c9cole Stra\u00dfe \u03b1\u03b2'; printf '%s' \"$x\"",
    "stdout": "\u00e9cole stra\u00dfe \u03b1\u03b2",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -u x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; declare -p x",
    "stdout": "declare -u x=$'\\303\\211COLE STRA\\303\\237E \\316\\261\\316\\262'\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -u x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; x+='\u00d6\u00c7\u03a3'; printf '%s' \"$x\"",
    "stdout": "\u00c9COLE STRA\u00dfE \u03b1\u03b2\u00d6\u00c7\u03a3",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -u x; read x <<<'\u00c9cole Stra\u00dfe \u03b1\u03b2'; printf '%s' \"$x\"",
    "stdout": "\u00c9COLE STRA\u00dfE \u03b1\u03b2",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -u x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; declare -p x",
    "stdout": "declare -u x=\"\u00c9COLE STRA\u00dfE \u0391\u0392\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -u x='\u00c9cole Stra\u00dfe \u03b1\u03b2'; x+='\u00d6\u00c7\u03a3'; printf '%s' \"$x\"",
    "stdout": "\u00c9COLE STRA\u00dfE \u0391\u0392\u00d6\u00c7\u03a3",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -u x; read x <<<'\u00c9cole Stra\u00dfe \u03b1\u03b2'; printf '%s' \"$x\"",
    "stdout": "\u00c9COLE STRA\u00dfE \u0391\u0392",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; (declare -u x=DeF); x=GhI; declare -p x",
    "stdout": "declare -l x=\"ghi\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; value=$(declare -u x=DeF); x=GhI; declare -p x",
    "stdout": "declare -l x=\"ghi\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; { declare -u x=DeF; } | :; x=GhI; declare -p x",
    "stdout": "declare -l x=\"ghi\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; { declare -u x=DeF; } & wait; x=GhI; declare -p x",
    "stdout": "declare -l x=\"ghi\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; (declare -l x=DeF); x=GhI; declare -p x",
    "stdout": "declare -u x=\"GHI\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; value=$(declare -l x=DeF); x=GhI; declare -p x",
    "stdout": "declare -u x=\"GHI\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; { declare -l x=DeF; } | :; x=GhI; declare -p x",
    "stdout": "declare -u x=\"GHI\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; { declare -l x=DeF; } & wait; x=GhI; declare -p x",
    "stdout": "declare -u x=\"GHI\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -l x=$'A\\xffB\\xc3\\x89C'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      255,
      98,
      195,
      137,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -l x=$'A\\xc3B\\xfeC'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      195,
      98,
      254,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -l x=$'A\\xffB'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      255,
      98
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -l x=$'A\\xe2\\x82\\xacB'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      226,
      130,
      172,
      98
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -l x=$'A\\xffB\\xc3\\x89C'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      255,
      98,
      195,
      169,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -l x=$'A\\xc3B\\xfeC'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      195,
      98,
      254,
      99
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -l x=$'A\\xffB'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      255,
      98
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -l x=$'A\\xe2\\x82\\xacB'; printf \"%s\" \"$x\"",
    "stdout": [
      97,
      226,
      130,
      172,
      98
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x; printf \"%s|%s\" \"${x:=AbC}\" \"$x\"",
    "stdout": "abc|abc",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; printf \"%s\" \"${x@A}\"",
    "stdout": "declare -l x='abc'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -rl x=AbC; declare -p x",
    "stdout": "declare -rl x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -u x=$'A\\xffB\\xc3\\x89C'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      255,
      66,
      195,
      137,
      67
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -u x=$'A\\xc3B\\xfeC'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      195,
      66,
      254,
      67
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -u x=$'A\\xffB'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      255,
      66
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; declare -u x=$'A\\xe2\\x82\\xacB'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      226,
      130,
      172,
      66
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -u x=$'A\\xffB\\xc3\\x89C'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      255,
      66,
      195,
      137,
      67
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -u x=$'A\\xc3B\\xfeC'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      195,
      66,
      254,
      67
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -u x=$'A\\xffB'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      255,
      66
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C.utf8; declare -u x=$'A\\xe2\\x82\\xacB'; printf \"%s\" \"$x\"",
    "stdout": [
      65,
      226,
      130,
      172,
      66
    ],
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x; printf \"%s|%s\" \"${x:=AbC}\" \"$x\"",
    "stdout": "ABC|ABC",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; printf \"%s\" \"${x@A}\"",
    "stdout": "declare -u x='ABC'",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ru x=AbC; declare -p x",
    "stdout": "declare -ru x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -al x; printf \"%s\" \"${x[2]:=AbC}\"; declare -p x",
    "stdout": "abcdeclare -al x=([2]=\"abc\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Al x; printf \"%s\" \"${x[Key]:=AbC}\"; declare -p x",
    "stdout": "abcdeclare -Al x=([Key]=\"abc\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x; declare -n r=x; printf \"%s\" \"${r:=AbC}\"; declare -p x",
    "stdout": "abcdeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -al x; i=0; printf \"%s\" \"${x[i++]:=AbC}\"; declare -p x",
    "stdout": "abcdeclare -al x=([1]=\"abc\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -au x; printf \"%s\" \"${x[2]:=AbC}\"; declare -p x",
    "stdout": "ABCdeclare -au x=([2]=\"ABC\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -Au x; printf \"%s\" \"${x[Key]:=AbC}\"; declare -p x",
    "stdout": "ABCdeclare -Au x=([Key]=\"ABC\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x; declare -n r=x; printf \"%s\" \"${r:=AbC}\"; declare -p x",
    "stdout": "ABCdeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -au x; i=0; printf \"%s\" \"${x[i++]:=AbC}\"; declare -p x",
    "stdout": "ABCdeclare -au x=([1]=\"ABC\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=AbC; x=DeF declare -l x=GhI; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF declare -l x=GhI; declare -p x",
    "stdout": "declare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF read x <<<GhI; declare -p x",
    "stdout": "declare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF printf -v x %s GhI; declare -p x",
    "stdout": "declare -l x=\"ghi\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF export x; declare -p x",
    "stdout": "declare -xl x=\"def\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF mapfile -t x <<<GhI; declare -p x",
    "stdout": "declare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; f() { local -I x; declare -p x; }; x=DeF f; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=AbC; x=DeF declare -u x=GhI; declare -p x",
    "stdout": "declare -- x=\"AbC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -l x=AbC; x=DeF declare -u x=GhI; declare -p x",
    "stdout": "declare -l x=\"abc\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF read x <<<GhI; declare -p x",
    "stdout": "declare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF printf -v x %s GhI; declare -p x",
    "stdout": "declare -u x=\"GHI\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF export x; declare -p x",
    "stdout": "declare -xu x=\"DEF\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; x=DeF mapfile -t x <<<GhI; declare -p x",
    "stdout": "declare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -u x=AbC; f() { local -I x; declare -p x; }; x=DeF f; declare -p x",
    "stdout": "declare -x x=\"DeF\"\ndeclare -u x=\"ABC\"\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`declaration case attribute ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

