/**
 * PortBee was called Portcurse before. Settings made with the old names still work:
 * each PORTCURSE_* environment variable is copied to its PORTBEE_* name, unless that is set too.
 */
for (const [name, value] of Object.entries(process.env)) {
  if (!name.startsWith("PORTCURSE_") || value === undefined) continue;
  const next = `PORTBEE_${name.slice("PORTCURSE_".length)}`;
  if (process.env[next] === undefined) process.env[next] = value;
}
