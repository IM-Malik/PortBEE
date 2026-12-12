// Docker's health check: PortBee answers on its port (8080, or 8443 with HTTPS, or PORT).
import net from "node:net";

const ports = process.env.PORT ? [Number(process.env.PORT)] : [8080, 8443];
const open = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port, timeout: 3000 });
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("timeout", () => (socket.destroy(), resolve(false)));
    socket.once("error", () => resolve(false));
  });

for (const port of ports) if (await open(port)) process.exit(0);
process.exit(1);
