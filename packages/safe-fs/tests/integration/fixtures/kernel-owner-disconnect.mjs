const send = process.send;
process.send = function (...args) {
  if (args[0].ready) process.disconnect();
  return send.apply(this, args);
};
