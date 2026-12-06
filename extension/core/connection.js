globalThis.ZT = globalThis.ZT || {};
// Parse data only: never open URLs or accept an arbitrary host from pairing text.
ZT.parseConnection = value => {
  const match = /^ztbridge:v1:([1-9]\d{3,4}):([a-f0-9]{64})$/i.exec(String(value || '').trim());
  if (!match) return null;
  const port = Number(match[1]);
  return port >= 1024 && port <= 65535 ? { port, token: match[2].toLowerCase() } : null;
};
