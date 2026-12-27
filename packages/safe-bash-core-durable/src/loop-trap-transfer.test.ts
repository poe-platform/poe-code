import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; descriptor failures use the durable filesystem diagnostic.
// Unit tests do not invoke a reference shell.
const cases = [
  {
    "name": "for two break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "for two continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody1:8\nbody2:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "for group break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do { printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; }; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "for group continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do { printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; }; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody1:8\nbody2:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "for nested break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf \"body:%s:%s\\n\" \"$x\" \"$y\"; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:8:1\nbody:8:2\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "for nested continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf \"body:%s:%s\\n\" \"$x\" \"$y\"; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7:2\nbody:8:1\nbody:8:2\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "arithmetic break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for ((x=$(kill -USR1 $$; printf 7);x<9;x++)); do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "arithmetic continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for ((x=$(kill -USR1 $$; printf 7);x<9;x++)); do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody1:8\nbody2:8\nfinal:0:9\n",
    "stderr": ""
  },
  {
    "name": "select break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; select x in \"$(kill -USR1 $$; printf 7)\"; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done <<< 1; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": "1) 7\n#? "
  },
  {
    "name": "select continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; select x in \"$(kill -USR1 $$; printf 7)\"; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done <<< 1; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\n\nfinal:1:7\n",
    "stderr": "1) 7\n#? #? "
  },
  {
    "name": "while break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; while [[ \"$(kill -USR1 $$; printf 7)\" -eq x++ ]]; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "while continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; while [[ \"$(kill -USR1 $$; printf 7)\" -eq x++ ]]; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:8\nhandler:9\nfinal:0:9\n",
    "stderr": ""
  },
  {
    "name": "for body break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in 7 8; do kill -USR1 $$; printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "for body continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in 7 8; do kill -USR1 $$; printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nhandler:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "for assignment break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; declare -i x; for x in 'a[$(kill -USR1 $$; printf 0)]+7' 8; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "for assignment continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; declare -i x; for x in 'a[$(kill -USR1 $$; printf 0)]+7' 8; do printf \"body1:%s\\n\" \"$x\"; printf \"body2:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody1:8\nbody2:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "single break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf \"body:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "single continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf \"body:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7\nbody:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "group single break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do { printf \"body:%s\\n\" \"$x\"; }; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "group single continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do { printf \"body:%s\\n\" \"$x\"; }; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "if single break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do if printf condition; then printf \"body:%s\\n\" \"$x\"; fi; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "if single continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do if printf condition; then printf \"body:%s\\n\" \"$x\"; fi; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nconditionbody:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "nested single break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf \"body:%s:%s\\n\" \"$x\" \"$y\"; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:8:1\nbody:8:2\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "nested single continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf \"body:%s:%s\\n\" \"$x\" \"$y\"; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7:2\nbody:8:1\nbody:8:2\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "nested empty break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in; do printf BAD; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "nested empty continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in; do printf BAD; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "nested two levels break 2",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break 2; printf BAD' USR1; for z in 1 2; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf \"body:%s:%s:%s\\n\" \"$z\" \"$x\" \"$y\"; done; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nhandler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "nested two levels continue 2",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue 2; printf BAD' USR1; for z in 1 2; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf \"body:%s:%s:%s\\n\" \"$z\" \"$x\" \"$y\"; done; done; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:1:8:1\nbody:1:8:2\nhandler:7\nbody:2:8:1\nbody:2:8:2\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "and-or break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf \"first:%s\\n\" \"$x\" && printf second; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "and-or continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf \"first:%s\\n\" \"$x\" && printf second; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfirst:8\nsecondfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "pipeline break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf body | :; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "pipeline continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf body | :; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "function break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; f(){ printf \"body:%s\\n\" \"$x\"; }; for x in \"$(kill -USR1 $$; printf 7)\" 8; do f; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "function continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; f(){ printf \"body:%s\\n\" \"$x\"; }; for x in \"$(kill -USR1 $$; printf 7)\" 8; do f; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "arithmetic single break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for ((x=$(kill -USR1 $$; printf 7);x<9;x++)); do printf \"body:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "arithmetic single continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for ((x=$(kill -USR1 $$; printf 7);x<9;x++)); do printf \"body:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7\nbody:8\nfinal:0:9\n",
    "stderr": ""
  },
  {
    "name": "select single break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; select x in \"$(kill -USR1 $$; printf 7)\"; do printf \"body:%s\\n\" \"$x\"; done <<< 1; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7\nfinal:0:7\n",
    "stderr": "1) 7\n#? "
  },
  {
    "name": "select single continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; select x in \"$(kill -USR1 $$; printf 7)\"; do printf \"body:%s\\n\" \"$x\"; done <<< 1; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:7\nbody:7\n\nfinal:1:7\n",
    "stderr": "1) 7\n#? #? "
  },
  {
    "name": "while single break",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; while [[ \"$(kill -USR1 $$; printf 7)\" -eq x++ ]]; do printf \"body:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "while single continue",
    "source": "x=7; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; while [[ \"$(kill -USR1 $$; printf 7)\" -eq x++ ]]; do printf \"body:%s\\n\" \"$x\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:8\nhandler:9\nfinal:0:9\n",
    "stderr": ""
  },
  {
    "name": "arithmetic body break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do ((x++)); done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:8:0\n",
    "stderr": ""
  },
  {
    "name": "arithmetic body continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do ((x++)); done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:9:0\n",
    "stderr": ""
  },
  {
    "name": "conditional body break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do [[ 0 -eq x++ ]]; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:1:8:0\n",
    "stderr": ""
  },
  {
    "name": "conditional body continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do [[ 0 -eq x++ ]]; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:1:9:0\n",
    "stderr": ""
  },
  {
    "name": "false body break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do ((0)); done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:1:7:0\n",
    "stderr": ""
  },
  {
    "name": "false body continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do ((0)); done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:1:8:0\n",
    "stderr": ""
  },
  {
    "name": "eval body break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do eval 'printf body' ; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7:0\n",
    "stderr": ""
  },
  {
    "name": "eval body continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do eval 'printf body' ; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbodyfinal:0:8:0\n",
    "stderr": ""
  },
  {
    "name": "function return trap break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do f; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7:0\n",
    "stderr": ""
  },
  {
    "name": "function return trap continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do f; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbodyreturnedfinal:0:8:0\n",
    "stderr": ""
  },
  {
    "name": "subshell body break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do (printf 'body:%s\\n' \"$x\"); done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7:0\n",
    "stderr": ""
  },
  {
    "name": "subshell body continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do (printf 'body:%s\\n' \"$x\"); done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbody:8\nfinal:0:8:0\n",
    "stderr": ""
  },
  {
    "name": "case body break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do case \"$(printf 7)\" in 7) printf body;; esac; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7:0\n",
    "stderr": ""
  },
  {
    "name": "case body continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do case \"$(printf 7)\" in 7) printf body;; esac; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbodyfinal:0:8:0\n",
    "stderr": ""
  },
  {
    "name": "redirect body break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf 'body:%s\\n' \"$x\" >&\"$(printf 2)\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:1:7:0\n",
    "stderr": "redirection: EBADF: bad file descriptor\n"
  },
  {
    "name": "redirect body continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf 'body:%s\\n' \"$x\" >&\"$(printf 2)\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:8:0\n",
    "stderr": "redirection: EBADF: bad file descriptor\nbody:8\n"
  },
  {
    "name": "arithmetic nested loop break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for ((y=1;y<3;y++)); do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbody:8:1\nbody:8:2\nfinal:0:8:3\n",
    "stderr": ""
  },
  {
    "name": "arithmetic nested loop continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for ((y=1;y<3;y++)); do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbody:7:2\nbody:8:1\nbody:8:2\nfinal:0:8:3\n",
    "stderr": ""
  },
  {
    "name": "while nested loop break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do while ((y++<2)); do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbody:8:1\nbody:8:2\nfinal:0:8:3\n",
    "stderr": ""
  },
  {
    "name": "while nested loop continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do while ((y++<2)); do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbody:7:1\nbody:7:2\nfinal:0:8:4\n",
    "stderr": ""
  },
  {
    "name": "until nested loop break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do until ((y++>=2)); do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbody:8:1\nbody:8:2\nfinal:0:8:3\n",
    "stderr": ""
  },
  {
    "name": "until nested loop continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do until ((y++>=2)); do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbody:8:1\nbody:8:2\nfinal:0:8:3\n",
    "stderr": ""
  },
  {
    "name": "nested redirection break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done >&\"$(printf 2)\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:1:7:0\n",
    "stderr": "redirection: EBADF: bad file descriptor\n"
  },
  {
    "name": "nested redirection continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do for y in 1 2; do printf 'body:%s:%s\\n' \"$x\" \"$y\"; done >&\"$(printf 2)\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:8:2\n",
    "stderr": "redirection: EBADF: bad file descriptor\nbody:8:1\nbody:8:2\n"
  },
  {
    "name": "function expansion break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do f \"$(printf 9)\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7:0\n",
    "stderr": ""
  },
  {
    "name": "function expansion continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do f \"$(printf 9)\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nbodyreturnedfinal:0:8:0\n",
    "stderr": ""
  },
  {
    "name": "handler signal break",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; break; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do kill -USR2 $$; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nfinal:0:7:0\n",
    "stderr": ""
  },
  {
    "name": "handler signal continue",
    "source": "x=0; y=0; set -T; f(){ printf body; }; trap 'printf returned' RETURN; trap 'printf second' USR2; trap 'printf \"handler:%s\\n\" \"$x\"; continue; printf BAD' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do kill -USR2 $$; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"",
    "status": 0,
    "stdout": "handler:7\nsecondfinal:0:8:0\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`loop trap transfer: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP', 'abort'] as const) test(`pending loop transfer survives recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('7')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=0; trap 'break' USR1; trap 'record host "$x"' USR2; for x in "$(kill -USR1 $$; value)" 8; do record body "$x"; done; record final "$x"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-leave' && event.signal === 'USR1') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const owner = saved.frames.findIndex((frame: { loopFlow?: unknown }) => frame.loopFlow !== undefined);
    const signal = saved.frames.findIndex((frame: { kind: string }) => frame.kind === 'signal');
    assert.ok(owner >= 0); assert.ok(signal >= 0);
    assert.equal(saved.frames[owner].loopFlow.breaks, 1); assert.equal(saved.frames[owner].loopFlow.continues, 0);
    assert.equal(saved.frames[owner].loopFlow.admitted, true); assert.equal(saved.frames[signal].shell, true);
    for (const flow of [null, false, {}, { ...saved.frames[owner].loopFlow, breaks: 0 }, { ...saved.frames[owner].loopFlow, continues: -1 }, { ...saved.frames[owner].loopFlow, breaks: 2 },
      { ...saved.frames[owner].loopFlow, action: 'exit' }, { ...saved.frames[owner].loopFlow, script: 999 }, { ...saved.frames[owner].loopFlow, target: 0 }]) {
      const invalid = JSON.parse(snapshot); invalid.frames[owner].loopFlow = flow;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    for (const shell of [undefined, null, 1, 'shell']) {
      const invalid = JSON.parse(snapshot); invalid.frames[signal].shell = shell;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const invalid = JSON.parse(snapshot); invalid.frames[signal].loopFlow = invalid.frames[owner].loopFlow;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('loop transfer cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, []); assert.equal(effects, 1);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR2');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, action === 'KILL' || action === 'TERM' ? [] : [...action === 'host' ? [['host', '7']] : [], ['body', '7'], ['final', '7']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

test('a pending loop transfer cannot reset the command budget on restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `trap 'break' USR1; for x in "$(kill -USR1 $$; printf 7)"; do :; done`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 5 } });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-leave' && event.signal === 'USR1') { reached = true; break; }
    }
    assert.ok(reached);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    await assert.rejects(execution.run(), /Command limit exceeded/);
  } finally { await fs.destroy(); }
});

