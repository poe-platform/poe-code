const fs = require("node:fs");
const size = Number(process.argv[2]);
const backing = fs.readFileSync("/input");
const view = backing.subarray(7, size + 13);
const stringify = JSON.stringify;
JSON.stringify = function (value, ...rest) {
  if (Array.isArray(value) && Array.isArray(value[1]))
    throw new Error("file writes must not serialize numeric byte arrays");
  return stringify.call(this, value, ...rest);
};

if (process.argv[3] === "/whole") {
  fs.writeFileSync("/whole", view.subarray(3, size + 3));
  console.log(fs.statSync("/whole").size);
} else if (process.argv[3] === "/positioned") {
  fs.writeFileSync("/positioned", Buffer.from([0x7e, 0x7e]));
  const fd = fs.openSync("/positioned", "r+");
  fs.writeSync(fd, Buffer.from([0x7e, 0x7e]), 0, 2, size + 2);
  console.log(fs.writeSync(fd, view, 3, size, 2));
  fs.closeSync(fd);
} else if (process.argv[3] === "/append") {
  fs.writeFileSync("/append", Buffer.from([0x41, 0x42]));
  const fd = fs.openSync("/append", "a");
  console.log(fs.writeSync(fd, view, 3, size, 0));
  fs.closeSync(fd);
}
