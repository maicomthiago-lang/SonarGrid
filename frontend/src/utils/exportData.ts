export function escapeXml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportRowsCsv(
  filename: string,
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][],
) {
  const csvCell = (v: unknown) => {
    const s = String(v ?? "");
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [headers.map(csvCell).join(";"), ...rows.map((r) => r.map(csvCell).join(";"))];
  triggerDownload(filename, `\uFEFF${lines.join("\r\n")}`, "text/csv;charset=utf-8;");
}

export function exportRowsExcel(
  filename: string,
  sheetName: string,
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][],
) {
  const headHtml = headers.map((h) => `<th>${escapeXml(h)}</th>`).join("");
  const bodyHtml = rows
    .map((r) => `<tr>${r.map((c) => `<td>${escapeXml(c)}</td>`).join("")}</tr>`)
    .join("");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${escapeXml(sheetName)}</title></head><body><table border="1"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></body></html>`;
  triggerDownload(filename, html, "application/vnd.ms-excel;charset=utf-8;");
}

export function exportRowsXml(
  filename: string,
  rootTag: string,
  itemTag: string,
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][],
) {
  const safeTag = (t: string) =>
    t
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9_]/g, "_")
      .replace(/^_+/, "") || "campo";
  const tags = headers.map(safeTag);
  const body = rows
    .map(
      (r) =>
        `  <${itemTag}>\n${r
          .map((c, i) => `    <${tags[i]}>${escapeXml(c)}</${tags[i]}>`)
          .join("\n")}\n  </${itemTag}>`,
    )
    .join("\n");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<${rootTag}>\n${body}\n</${rootTag}>`;
  triggerDownload(filename, xml, "application/xml;charset=utf-8;");
}

export function exportRowsJson(filename: string, data: unknown) {
  triggerDownload(filename, JSON.stringify(data, null, 2), "application/json;charset=utf-8;");
}
