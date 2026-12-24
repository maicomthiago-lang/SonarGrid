export const SITUACOES = ["Novo", "Ativo", "Em estoque", "Em manutenção", "Inativo", "Desativado"];

export const ASSET_CLASSES = [
  "NOTEBOOK",
  "DESKTOP",
  "SERVIDOR",
  "VM",
  "CAMERA",
  "ROTEADOR",
  "IMPRESSORA",
  "MOBILE",
  "SMART_TV",
  "IOT",
  "NAS",
];

export const SOFTWARE_CLASSES = [
  "Não gerenciado",
  "Grátis / Sistema",
  "Grátis / Open Source",
  "Sistema / Gratuito",
  "Padrão",
  "Proibido",
];

export function formatTime(ts?: number | null): string {
  if (!ts) return "—";
  try {
    return new Date(ts * 1000).toLocaleString("pt-BR");
  } catch {
    return "—";
  }
}

export function formatArchLabel(arch?: string): string {
  const a = String(arch || "").toUpperCase();
  if (a === "AMD64" || a === "X86_64" || a === "X64") return "64 bits / x64";
  if (a === "X86" || a === "I386" || a === "I686") return "32 bits / x86";
  if (a === "ARM64" || a === "AARCH64") return "ARM 64 bits";
  return arch || "—";
}

export function parseMoneyBRL(val?: string): number {
  const s = String(val || "").replace(/[^\d.,-]/g, "").trim();
  if (!s) return NaN;
  if (s.includes(",") && s.includes(".")) return parseFloat(s.replace(/\./g, "").replace(",", "."));
  if (s.includes(",")) return parseFloat(s.replace(",", "."));
  return parseFloat(s);
}

export function parseDateBR(val?: string): Date | null {
  const s = String(val || "").trim();
  const br = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (br) return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]));
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  return null;
}

export function formatBRL(n: number): string {
  return Number(n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function colorForPct(pct?: number): string {
  const v = Number(pct) || 0;
  if (v >= 85) return "#f43f5e";
  if (v >= 65) return "#f59e0b";
  return "#10b981";
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob(["\uFEFF" + content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
