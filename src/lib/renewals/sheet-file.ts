import { parseCsv } from "./logic";

/**
 * Reads the rows of a .csv or .xlsx file in the browser. An .xlsx file is a zip of XML files;
 * this unpacks only the first sheet and its shared strings with the browser's own decompressor,
 * so no spreadsheet library is needed.
 */
export async function readSheetFile(file: File): Promise<string[][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".xls"))
    throw new Error(
      "Old .xls files can't be read. In Excel, use Save As → Excel Workbook (.xlsx) or CSV.",
    );
  if (file.size > 5 * 1024 * 1024) throw new Error("That file is over 5 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) return parseCsv(new TextDecoder().decode(bytes));
  return readXlsx(bytes);
}

type Entry = { method: number; size: number; offset: number };

function zipEntries(bytes: Uint8Array): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("This doesn't look like an Excel file.");
  const count = view.getUint16(end + 10, true);
  let pos = view.getUint32(end + 16, true);
  const entries = new Map<string, Entry>();
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const size = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const offset = view.getUint32(pos + 42, true);
    entries.set(decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen)), {
      method,
      size,
      offset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function unzip(bytes: Uint8Array, entry: Entry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start =
    entry.offset +
    30 +
    view.getUint16(entry.offset + 26, true) +
    view.getUint16(entry.offset + 28, true);
  const data = bytes.slice(start, start + entry.size);
  if (entry.method === 0) return new TextDecoder().decode(data);
  if (entry.method !== 8)
    throw new Error("This Excel file uses compression the browser can't open. Save it as CSV.");
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(stream).text();
}

function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  const entries = zipEntries(bytes);
  const read = async (path: string) => {
    const entry = entries.get(path);
    return entry ? unzip(bytes, entry) : null;
  };
  const xml = (text: string) => new DOMParser().parseFromString(text, "application/xml");

  // The first sheet, as the workbook lists it.
  let sheetPath = "xl/worksheets/sheet1.xml";
  const workbook = await read("xl/workbook.xml");
  const rels = await read("xl/_rels/workbook.xml.rels");
  if (workbook && rels) {
    const first = xml(workbook).getElementsByTagName("sheet")[0];
    const relId =
      first?.getAttribute("r:id") ??
      first?.getAttributeNS(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "id",
      );
    for (const rel of Array.from(xml(rels).getElementsByTagName("Relationship"))) {
      if (rel.getAttribute("Id") === relId) {
        const target = rel.getAttribute("Target") ?? "";
        sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
      }
    }
  }
  const sheet = await read(sheetPath);
  if (!sheet) throw new Error("Could not find a sheet in this Excel file.");
  const sharedText = await read("xl/sharedStrings.xml");
  const shared = sharedText
    ? Array.from(xml(sharedText).getElementsByTagName("si")).map((si) => si.textContent ?? "")
    : [];

  const rows: string[][] = [];
  for (const rowNode of Array.from(xml(sheet).getElementsByTagName("row"))) {
    const row: string[] = [];
    let next = 0;
    for (const cell of Array.from(rowNode.getElementsByTagName("c"))) {
      const ref = cell.getAttribute("r");
      const index = ref ? columnIndex(ref) : next;
      next = index + 1;
      const type = cell.getAttribute("t");
      const value = cell.getElementsByTagName("v")[0]?.textContent ?? "";
      let text: string;
      if (type === "s") text = shared[Number(value)] ?? "";
      else if (type === "inlineStr") text = cell.getElementsByTagName("is")[0]?.textContent ?? "";
      else if (type === "b") text = value === "1" ? "TRUE" : "FALSE";
      else text = value;
      while (row.length < index) row.push("");
      row[index] = text;
    }
    const rowNumber = Number(rowNode.getAttribute("r")) || rows.length + 1;
    while (rows.length < rowNumber - 1) rows.push([]);
    rows.push(row);
  }
  // Drop empty rows above the header.
  while (rows.length && rows[0].every((cell) => !cell.trim())) rows.shift();
  return rows;
}

// ---------- Export ----------

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (value: string) => value.replace(/[&<>"]/g, (ch) => ENTITIES[ch] ?? ch);

/** Downloads sheets as one Excel file (SpreadsheetML, opens in Excel and LibreOffice). */
export function downloadWorkbook(fileName: string, sheets: { name: string; rows: string[][] }[]) {
  const body = sheets
    .map(
      (sheet) =>
        `<Worksheet ss:Name="${esc(sheet.name)}"><Table>${sheet.rows
          .map(
            (cells) =>
              `<Row>${cells.map((cell) => `<Cell><Data ss:Type="String">${esc(cell)}</Data></Cell>`).join("")}</Row>`,
          )
          .join("")}</Table></Worksheet>`,
    )
    .join("");
  const xmlText = `<?xml version="1.0"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">${body}</Workbook>`;
  downloadText(fileName, xmlText, "application/vnd.ms-excel");
}

export function downloadText(fileName: string, content: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
