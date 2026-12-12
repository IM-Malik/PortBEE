// Builds src/lib/oui/oui.json, the offline MAC vendor table, from the IEEE registry.
//
// The registry data comes from the "oui-data" npm package (BSD-2-Clause, republishes the IEEE lists).
// To refresh the table later, on a machine with internet access:
//   npm pack oui-data && tar xzf oui-data-*.tgz
//   node scripts/build-oui.mjs package/index.json
// The app itself never needs the internet to look up a vendor: it reads the generated file.
import { readFileSync, writeFileSync } from "node:fs";

const input = process.argv[2] ?? "node_modules/oui-data/index.json";
const output = new URL("../src/lib/oui/oui.json", import.meta.url);

const source = JSON.parse(readFileSync(input, "utf8"));
const table = {};
for (const [prefix, text] of Object.entries(source)) {
  // Each entry is "Company\nStreet\nCity\nCountry". Only the company name is needed.
  const name = String(text).split("\n")[0].trim();
  if (name && /^[0-9A-F]{6}$|^[0-9A-F]{7}$|^[0-9A-F]{9}$/.test(prefix))
    table[prefix.toUpperCase()] = name;
}
writeFileSync(output, JSON.stringify(table));
console.log(`Wrote ${Object.keys(table).length} entries to ${output.pathname}`);
