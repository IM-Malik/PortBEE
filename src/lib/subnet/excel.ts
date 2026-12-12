import type { SubnetRow } from "./types";

const ENTITIES: Record<string, string> = {
  "&": "\u0026amp;",
  "<": "\u0026lt;",
  ">": "\u0026gt;",
  '"': "\u0026quot;",
};

function xmlEscape(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => ENTITIES[ch] ?? ch);
}

export function downloadSubnetExcel(rows: SubnetRow[]) {
  const header = ["IP", "Hostname", "MAC", "Status", "Latency_ms", "TTL", "Open_ports"];
  const dataRows = rows.map((row) => {
    const r = row.result;
    return [
      row.ip,
      r?.hostname ?? "",
      r?.mac ?? "",
      r?.status === "up" ? "Up" : r?.status === "down" ? "Down" : row.job,
      r?.latencyMs == null ? "" : String(r.latencyMs),
      r?.ttl == null ? "" : String(r.ttl),
      r?.openPorts.join(" ") ?? "",
    ];
  });

  const sheetRows = [header, ...dataRows]
    .map(
      (cells) =>
        `<Row>${cells
          .map((cell) => `<Cell><Data ss:Type="String">${xmlEscape(cell)}</Data></Cell>`)
          .join("")}</Row>`,
    )
    .join("");

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="Subnet">
  <Table>${sheetRows}</Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: "application/vnd.ms-excel" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "subnet-scan.xls";
  anchor.click();
  URL.revokeObjectURL(url);
}
