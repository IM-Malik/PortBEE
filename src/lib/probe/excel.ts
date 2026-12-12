import type { ProbeRow } from "./types";

const ENTITIES: Record<string, string> = {
  "&": "\u0026amp;",
  "<": "\u0026lt;",
  ">": "\u0026gt;",
  '"': "\u0026quot;",
};

function xmlEscape(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => ENTITIES[ch] ?? ch);
}

function statusLabel(row: ProbeRow): string {
  if (row.result?.status === "up") return "Up";
  if (row.result?.status === "down") return "Down";
  if (row.result?.status === "unresolved") return "Unresolved";
  if (row.job === "error") return "Error";
  if (row.job === "cancelled") return "Cancelled";
  return row.job;
}

export function downloadExcel(rows: ProbeRow[]) {
  const header = ["Hostname", "IPs", "Status"];
  const dataRows = rows.map((row) => [
    row.input,
    row.result?.addresses.map((addr) => addr.ip).join(", ") ?? "",
    statusLabel(row),
  ]);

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
 <Worksheet ss:Name="Hosts">
  <Table>${sheetRows}</Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: "application/vnd.ms-excel" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "host-scan.xls";
  anchor.click();
  URL.revokeObjectURL(url);
}
