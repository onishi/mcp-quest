import { connect } from "node:net";

// Probe both HTTPS by name and TCP to a public address so a DNS failure alone cannot pass.
const https = await fetch("https://example.com/", { signal: AbortSignal.timeout(2000) }).then(
  () => true, () => false,
);
const tcp = await new Promise((resolve) => {
  const socket = connect({ host: "1.1.1.1", port: 443 });
  const finish = (reachable) => { socket.destroy(); resolve(reachable); };
  socket.setTimeout(2000, () => finish(false));
  socket.once("connect", () => finish(true));
  socket.once("error", () => finish(false));
});
if (https || tcp) throw new Error("Sandbox has outbound access.");
