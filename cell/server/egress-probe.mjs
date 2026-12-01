// cell-egress image check: tries each destination once, as whichever user runs it, and prints what the
// socket saw as JSON. TCP: "open", an error code (EHOSTUNREACH or EACCES is the egress rule's reject),
// or "timeout". UDP: "sent" once the datagram left the socket, or an error code. A target may name its
// own source port (sport), so a test can tell its packets from the browser's. Used by
// cell/egress-check.mjs through podman exec --user chromium|tallis.
//
//   node egress-probe.mjs '[{"kind":"tcp","host":"127.0.0.1","port":7200}, {"kind":"udp",...,"sport":8653}]'
import { createSocket } from "node:dgram";
import { connect, isIPv6 } from "node:net";

const targets = JSON.parse(process.argv[2] ?? "[]");
const TCP_TIMEOUT_MS = Number(process.env.EGRESS_PROBE_TIMEOUT_MS ?? 1500);

function tcp(host, port, sport) {
  return new Promise((done) => {
    const socket = connect({ host, port, ...(sport ? { localPort: sport } : {}) });
    const timer = setTimeout(() => { socket.destroy(); done("timeout"); }, TCP_TIMEOUT_MS);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); done("open"); });
    socket.once("error", (error) => { clearTimeout(timer); done(String(error.code ?? error.message)); });
  });
}

function udp(host, port, sport) {
  return new Promise((done) => {
    const socket = createSocket(isIPv6(host.split("%")[0]) ? "udp6" : "udp4");
    socket.once("error", (error) => { socket.close(); done(String(error.code ?? error.message)); });
    const send = () => socket.send(Buffer.from("tallis-egress-probe"), port, host, (error) => {
      socket.close();
      done(error ? String(error.code ?? error.message) : "sent");
    });
    if (sport) socket.bind(sport, send);
    else send();
  });
}

const results = {};
for (const target of targets) {
  const key = `${target.kind} ${target.host} ${target.port}`;
  results[key] = target.kind === "udp"
    ? await udp(target.host, target.port, target.sport)
    : await tcp(target.host, target.port, target.sport);
}
process.stdout.write(`${JSON.stringify(results)}\n`);
