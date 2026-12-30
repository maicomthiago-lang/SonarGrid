import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, History, Printer, Save, ShieldCheck, Upload } from "lucide-react";
import { api } from "../api";
import { StatusBadge, SvgDonutFree, SvgGauge, SvgGroupedBarChart } from "../components/Charts";
import type {
  AssetTabId,
  HistoryItem,
  Host,
  OccurrenceItem,
  PerformanceData,
  SoftwareItem,
} from "../types";
import {
  ASSET_CLASSES,
  SITUACOES,
  SOFTWARE_CLASSES,
  downloadTextFile,
  formatArchLabel,
  formatBRL,
  formatTime,
  parseDateBR,
  parseMoneyBRL,
} from "../utils";

export function AssetView({
  hostId,
  hosts = [],
  onSelectHost,
  onBack,
  onSaved,
  onToast,
}: {
  hostId: string;
  hosts?: Host[];
  onSelectHost?: (id: string) => void;
  onBack: () => void;
  onSaved: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const [host, setHost] = useState<Host | null>(null);
  const [form, setForm] = useState<Record<string, string | number>>({});
  const [tab, setTab] = useState<AssetTabId>("principal");
  const [softwares, setSoftwares] = useState<SoftwareItem[]>([]);
  const [swFilter, setSwFilter] = useState("");
  const [occurrences, setOccurrences] = useState<OccurrenceItem[]>([]);
  const [perf, setPerf] = useState<PerformanceData | null>(null);
  const [perf15, setPerf15] = useState(false);
  const [historyItems, setHistoryItems] = useState<HistoryItem[] | null>(null);
  const [dossierOpts, setDossierOpts] = useState({ softwares: false, ocorrencias: false, processos: false });
  const [occTipo, setOccTipo] = useState("Informação");
  const [occTitulo, setOccTitulo] = useState("");
  const [occDesc, setOccDesc] = useState("");
  const [adapterPickerOpen, setAdapterPickerOpen] = useState(false);
  const [printerPickerOpen, setPrinterPickerOpen] = useState(false);
  const [monitoredAdapters, setMonitoredAdapters] = useState<string[] | null>(() => {
    try {
      const raw = window.localStorage.getItem(`sg_mon_ifaces_${hostId}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [monitoredPrinters, setMonitoredPrinters] = useState<string[] | null>(() => {
    try {
      const raw = window.localStorage.getItem(`sg_mon_printers_${hostId}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [hostSearch, setHostSearch] = useState("");
  const [checkingWarranty, setCheckingWarranty] = useState(false);

  const loadHost = async () => {
    const h = await api<Host>(`/api/hosts/${encodeURIComponent(hostId)}`);
    setHost(h);
    setForm({
      alias: h.alias || h.hostname || "",
      situacao: h.situacao || "Novo",
      classe: h.classe || "DESKTOP",
      patrimonio: h.patrimonio || "",
      codigo_qr: h.codigo_qr || "",
      codigo_barras: h.codigo_barras || "",
      codigo_rfid: h.codigo_rfid || "",
      local_nome: h.local_nome || h.group_name || "",
      departamento: h.departamento || "",
      subdepartamento: h.subdepartamento || "",
      pessoa: h.pessoa || "",
      vinculo: h.vinculo || "Automático",
      responsavel: h.responsavel || "",
      local_fisico: h.local_fisico || "",
      asset_status: h.asset_status || "",
      data_compra: h.data_compra || "",
      nota_fiscal: h.nota_fiscal || "",
      valor_compra: h.valor_compra || "",
      custo_anual: h.custo_anual || "",
      meses_depreciacao: h.meses_depreciacao ?? 36,
      residuo: h.residuo || "",
      data_garantia: h.data_garantia || "",
      garantia_estendida: h.garantia_estendida || "",
      observacoes: h.observacoes || "",
    });
  };

  useEffect(() => {
    loadHost().catch((e) => onToast(`Erro ao carregar host: ${(e as Error).message}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId]);

  useEffect(() => {
    if (tab === "softwares") {
      api<{ softwares: SoftwareItem[] }>(`/api/hosts/${encodeURIComponent(hostId)}/softwares`)
        .then((r) => setSoftwares(r.softwares || []))
        .catch(() => {});
    } else if (tab === "ocorrencias") {
      api<{ occurrences: OccurrenceItem[] }>(`/api/hosts/${encodeURIComponent(hostId)}/occurrences`)
        .then((r) => setOccurrences(r.occurrences || []))
        .catch(() => {});
    } else if (tab === "performance") {
      api<PerformanceData>(`/api/hosts/${encodeURIComponent(hostId)}/performance?days=${perf15 ? 15 : 90}`)
        .then(setPerf)
        .catch(() => {});
    }
  }, [tab, hostId, perf15]);

  const setField = (k: string, v: string | number) => setForm((prev) => ({ ...prev, [k]: v }));

  const saveAsset = async () => {
    try {
      const res = await api<{ host: Host }>(`/api/hosts/${encodeURIComponent(hostId)}/asset`, {
        method: "PUT",
        body: JSON.stringify(form),
      });
      setHost(res.host);
      onToast("Alterações salvas com sucesso!");
      await onSaved();
    } catch (e) {
      onToast(`Erro ao salvar: ${(e as Error).message}`);
    }
  };

  const handleWarrantyLookup = async () => {
    if (!host) return;
    setCheckingWarranty(true);
    try {
      const res = await api<{
        found: boolean;
        data?: { data_compra?: string; data_garantia?: string };
        host?: Host;
        serial_number?: string;
        warranty_url?: string;
        message?: string;
      }>(`/api/hosts/${encodeURIComponent(host.id)}/warranty-lookup`, { method: "POST" });
      if (res.found && res.data) {
        setForm((prev) => ({
          ...prev,
          data_compra: res.data?.data_compra || prev.data_compra,
          data_garantia: res.data?.data_garantia || prev.data_garantia,
          observacoes: res.host?.observacoes || prev.observacoes,
        }));
        if (res.host) setHost(res.host);
        onToast(res.message || "Garantia preenchida automaticamente!");
        return;
      }
      const serial = String(res.serial_number || host.serial_number || "").trim();
      if (serial) {
        try {
          await navigator.clipboard.writeText(serial);
        } catch {}
      }
      onToast(res.message || "Abrindo página oficial do fabricante (serial copiado).");
      if (res.warranty_url) window.open(res.warranty_url, "_blank", "noopener");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setCheckingWarranty(false);
    }
  };

  const handleImportWarrantyText = () => {
    const raw = window.prompt("Cole aqui o texto copiado da página de garantia do fabricante (Ctrl+A, Ctrl+C):");
    if (!raw || !raw.trim()) return;
    const monthsPt: Record<string, string> = {
      janeiro: "01",
      fevereiro: "02",
      março: "03",
      marco: "03",
      abril: "04",
      maio: "05",
      junho: "06",
      julho: "07",
      agosto: "08",
      setembro: "09",
      outubro: "10",
      novembro: "11",
      dezembro: "12",
    };
    const parsePt = (txt: string) => {
      const m1 = txt.match(/([a-zç]+)\s+(\d{1,2}),?\s+(\d{4})/i);
      if (m1 && monthsPt[m1[1].toLowerCase()]) {
        return `${m1[2].padStart(2, "0")}/${monthsPt[m1[1].toLowerCase()]}/${m1[3]}`;
      }
      const m2 = txt.match(/(\d{1,2})\s+de\s+([a-zç]+)\s+de\s+(\d{4})/i);
      if (m2 && monthsPt[m2[2].toLowerCase()]) {
        return `${m2[1].padStart(2, "0")}/${monthsPt[m2[2].toLowerCase()]}/${m2[3]}`;
      }
      const m3 = txt.match(/(\d{2}\/\d{2}\/\d{4})/);
      return m3 ? m3[1] : "";
    };
    const startM = raw.match(/(?:Data\s+de\s+(?:envio|in[ií]cio)|Start\s+Date|Ship\s+Date)\s*[:\-]?\s*([^\r\n]+)/i);
    const endM = raw.match(/(?:Data\s+de\s+t[ée]rmino|End\s+Date|Expiration\s+Date|Vencimento)\s*[:\-]?\s*([^\r\n]+)/i);
    const expM = raw.match(/(?:C[óo]digo\s+de\s+servi[çc]o\s+expresso|Express\s+Service\s+Code)\s*[:\-]?\s*(\d{6,16})/i);
    const planM = raw.match(/(?:Planejar|Plano|Plan|Service\s+Level)\s*[:\-]?\s*([^\r\n]+)/i);

    const dtStart = parsePt(startM?.[1] || "");
    const dtEnd = parsePt(endM?.[1] || "");
    const notes = [
      expM ? `Express: ${expM[1]}` : "",
      planM ? `Plano: ${planM[1].trim()}` : "",
      dtEnd ? `Término garantia: ${dtEnd}` : "",
    ].filter(Boolean);

    setForm((prev) => ({
      ...prev,
      data_compra: dtStart || prev.data_compra,
      data_garantia: dtEnd || prev.data_garantia,
      observacoes: notes.length
        ? `${String(prev.observacoes || "").trim()}\n${notes.join(" | ")}`.trim()
        : prev.observacoes,
    }));
    onToast("Dados importados! Confira os campos e clique em Salvar Alterações.");
  };

  const depr = useMemo(() => {
    const price = parseMoneyBRL(String(form.valor_compra || ""));
    const monthsTotal = Math.max(1, Number(form.meses_depreciacao) || 36);
    if (!Number.isFinite(price) || price <= 0) return null;
    const dt = parseDateBR(String(form.data_compra || ""));
    const monthly = price / monthsTotal;
    const annual = monthly * 12;
    let monthsUsed = 0;
    if (dt && !Number.isNaN(dt.getTime())) {
      const now = new Date();
      monthsUsed = Math.max(0, (now.getFullYear() - dt.getFullYear()) * 12 + (now.getMonth() - dt.getMonth()));
    }
    const accumulated = dt ? Math.min(monthsUsed, monthsTotal) * monthly : 0;
    const pct = Math.min(100, Math.round((accumulated / price) * 100));
    const currentEst = Math.max(0, price - accumulated);
    return { monthsTotal, monthsUsed, hasDate: Boolean(dt), monthly, annual, accumulated, pct, currentEst };
  }, [form.valor_compra, form.data_compra, form.meses_depreciacao]);

  const classOptions = useMemo(() => {
    const cur = String(form.classe || "DESKTOP");
    return ASSET_CLASSES.includes(cur) ? ASSET_CLASSES : [...ASSET_CLASSES, cur];
  }, [form.classe]);

  const filteredSoftwares = useMemo(() => {
    const q = swFilter.trim().toLowerCase();
    if (!q) return softwares;
    return softwares.filter(
      (s) =>
        s.software_name.toLowerCase().includes(q) ||
        (s.classificacao || "").toLowerCase().includes(q) ||
        (s.publisher || "").toLowerCase().includes(q)
    );
  }, [softwares, swFilter]);

  if (!host) {
    return <div className="sg-panel p-8 text-center text-sm text-slate-400">Carregando ativo...</div>;
  }

  const inv = host.inventory || {};
  const disks = inv.disks || [];
  const d1 = disks[0] || {};
  const d2 = disks[1] || {};
  const mb = inv.motherboard || {};

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center gap-2">
        <button type="button" className="sg-btn" onClick={onBack}>
          <ArrowLeft size={15} /> Voltar
        </button>
        <button type="button" className="sg-btn-primary" onClick={saveAsset}>
          <Save size={15} /> Salvar Alterações
        </button>
        <button
          type="button"
          className="sg-btn"
          onClick={async () => {
            const res = await api<{ history: HistoryItem[] }>(`/api/hosts/${encodeURIComponent(host.id)}/history`);
            setHistoryItems(res.history || []);
          }}
        >
          <History size={15} /> Histórico
        </button>
        <button type="button" className="sg-btn" onClick={() => window.print()}>
          <Printer size={15} /> Imprimir
        </button>
        <div className="ml-auto">
          <StatusBadge status={host.has_agent ? host.status : "Sem agente"} />
        </div>
      </div>

      <div className="no-print flex flex-wrap gap-1.5 rounded-xl border border-slate-800 bg-sg-surface p-1.5">
        {(
          [
            ["principal", "Principal"],
            ["ocorrencias", "Ocorrências"],
            ["softwares", "Softwares"],
            ["processos", "Processos"],
            ["performance", "Performance"],
            ["dossie", "Dossiê"],
          ] as [AssetTabId, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              tab === id
                ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-400"
                : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "principal" && (
        <div className="space-y-3">
          {hosts.length > 0 && onSelectHost && (() => {
            const q = hostSearch.trim().toLowerCase();
            const matches = q
              ? hosts
                  .filter((h) => {
                    const hay = `${h.alias || ""} ${h.hostname || ""} ${h.ip_address || ""}`.toLowerCase();
                    return hay.includes(q);
                  })
                  .slice(0, 8)
              : [];
            return (
              <div className="no-print relative flex flex-wrap items-center gap-2 rounded-lg border border-slate-800/80 bg-sg-surface/60 px-3 py-2">
                <label className="text-[11px] font-medium text-slate-400">Buscar host:</label>
                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <input
                    type="text"
                    value={hostSearch}
                    onChange={(e) => setHostSearch(e.target.value)}
                    placeholder="Digite o nome do host, alias ou IP..."
                    className="sg-input h-7 w-full px-2 py-0.5 text-[11px]"
                  />
                  {q && (
                    <div className="absolute left-0 right-0 top-8 z-30 max-h-56 overflow-y-auto rounded-lg border border-slate-700 bg-sg-elevated shadow-2xl">
                      {matches.length === 0 ? (
                        <div className="px-3 py-2 text-[11px] text-slate-400">Nenhum host encontrado.</div>
                      ) : (
                        matches.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setHostSearch("");
                              onSelectHost(m.id);
                            }}
                            className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11px] transition hover:bg-emerald-500/15 ${
                              m.id === hostId ? "bg-emerald-500/10 text-emerald-300" : "text-slate-200"
                            }`}
                          >
                            <span className="truncate font-medium">{m.alias || m.hostname}</span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              {m.ip_address || "—"}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
          <div className="grid gap-3 lg:grid-cols-2">
          <div className="sg-panel space-y-1.5 p-3.5">
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-sky-400">
              Identificação &amp; Gestão do Ativo
            </h3>
            {[
              ["Nome", "alias"],
              ["Patrimônio", "patrimonio"],
              ["Código QR", "codigo_qr"],
              ["Código de barras", "codigo_barras"],
              ["Local", "local_nome"],
              ["Departamento", "departamento"],
              ["Pessoa", "pessoa"],
              ["Responsável", "responsavel"],
              ["Local Físico", "local_fisico"],
              ["Status", "asset_status"],
            ].map(([lbl, key]) => (
              <div key={key} className="grid grid-cols-[118px_1fr] items-center gap-1.5 text-[11px]">
                <label className="truncate text-slate-400">{lbl}</label>
                <input
                  className="sg-input h-7 px-2 py-0.5 text-[11px]"
                  value={String(form[key] ?? "")}
                  onChange={(e) => setField(key, e.target.value)}
                />
              </div>
            ))}
            <div className="grid grid-cols-[118px_1fr] items-center gap-1.5 text-[11px]">
              <label className="text-slate-400">Situação</label>
              <select
                className="sg-input h-7 px-2 py-0.5 text-[11px]"
                value={String(form.situacao || "Novo")}
                onChange={(e) => setField("situacao", e.target.value)}
              >
                {SITUACOES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-[118px_1fr] items-center gap-1.5 text-[11px]">
              <label className="text-slate-400">Classe</label>
              <select
                className="sg-input h-7 px-2 py-0.5 text-[11px]"
                value={String(form.classe || "DESKTOP")}
                onChange={(e) => setField("classe", e.target.value)}
              >
                {classOptions.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-sky-400">
                Aquisição &amp; Garantia
              </h3>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="sg-btn sg-btn-sm" onClick={handleImportWarrantyText}>
                  <Upload size={12} /> Importar texto
                </button>
                <button
                  type="button"
                  className="sg-btn sg-btn-sm"
                  disabled={checkingWarranty || !(host.serial_number || host.manufacturer)}
                  onClick={handleWarrantyLookup}
                >
                  <ShieldCheck size={12} /> {checkingWarranty ? "Consultando..." : "Consultar Garantia"}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
              <label className="text-slate-400">Data de compra</label>
              <input
                className="sg-input py-1.5 text-xs"
                placeholder="DD/MM/AAAA"
                value={String(form.data_compra || "")}
                onChange={(e) => setField("data_compra", e.target.value)}
              />
            </div>
            <div className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
              <label className="text-slate-400">Nota fiscal</label>
              <input
                className="sg-input py-1.5 text-xs"
                value={String(form.nota_fiscal || "")}
                onChange={(e) => setField("nota_fiscal", e.target.value)}
              />
            </div>
            <div className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
              <label className="text-slate-400">Compra / Anual</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  className="sg-input py-1.5 text-xs"
                  placeholder="R$ Compra"
                  value={String(form.valor_compra || "")}
                  onChange={(e) => setField("valor_compra", e.target.value)}
                />
                <input
                  className="sg-input py-1.5 text-xs"
                  placeholder="R$ Anual"
                  value={String(form.custo_anual || "")}
                  onChange={(e) => setField("custo_anual", e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
              <label className="text-slate-400">Depreciação / Resíduo</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={1}
                  className="sg-input py-1.5 text-xs"
                  value={String(form.meses_depreciacao ?? 36)}
                  onChange={(e) => setField("meses_depreciacao", Number(e.target.value) || 36)}
                />
                <input
                  className="sg-input py-1.5 text-xs"
                  placeholder="Resíduo R$"
                  value={String(form.residuo || "")}
                  onChange={(e) => setField("residuo", e.target.value)}
                />
              </div>
            </div>

            <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 p-3 text-xs">
              {!depr ? (
                <span className="text-slate-400">
                  Informe o <strong>Valor de compra</strong> e a <strong>Data de compra</strong> para calcular a
                  depreciação automaticamente. Todos os campos continuam editáveis.
                </span>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap justify-between gap-2">
                    <strong className="text-sky-400">Depreciação Linear ({depr.monthsTotal}m)</strong>
                    <span className="text-slate-400">
                      {depr.hasDate ? `${depr.monthsUsed} mês(es) · ${depr.pct}% depreciado` : "Informe data de compra"}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <span className="block text-[10px] text-slate-500">Mensal</span>
                      <strong>{formatBRL(depr.monthly)}</strong>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-500">Anual</span>
                      <strong>{formatBRL(depr.annual)}</strong>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-500">Acumulada</span>
                      <strong className="text-amber-400">{formatBRL(depr.accumulated)}</strong>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-500">Valor atual est.</span>
                      <strong className="text-emerald-400">{formatBRL(depr.currentEst)}</strong>
                    </div>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full"
                      style={{
                        width: `${depr.pct}%`,
                        backgroundColor: depr.pct >= 100 ? "#f43f5e" : "#2997ff",
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="sg-btn sg-btn-sm"
                      onClick={() => setField("custo_anual", depr.annual.toFixed(2).replace(".", ","))}
                    >
                      Sugerir Anual
                    </button>
                    <button
                      type="button"
                      className="sg-btn sg-btn-sm"
                      onClick={() => setField("residuo", depr.currentEst.toFixed(2).replace(".", ","))}
                    >
                      Aplicar no Resíduo
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
              <label className="text-slate-400">Garantia / Estendida</label>
              <div className="space-y-1.5">
                <div className="grid grid-cols-2 gap-2">
                  <input
                    className="sg-input py-1.5 text-xs"
                    placeholder="DD/MM/AAAA"
                    value={String(form.data_garantia || "")}
                    onChange={(e) => setField("data_garantia", e.target.value)}
                  />
                  <input
                    className="sg-input py-1.5 text-xs"
                    placeholder="Estendida"
                    value={String(form.garantia_estendida || "")}
                    onChange={(e) => setField("garantia_estendida", e.target.value)}
                  />
                </div>
                {(() => {
                  const gDate = parseDateBR(String(form.data_garantia || ""));
                  if (!gDate) return null;
                  const expired = gDate.getTime() < Date.now();
                  return (
                    <span
                      className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-medium ${
                        expired
                          ? "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                          : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                      }`}
                    >
                      {expired
                        ? `Garantia expirada em ${gDate.toLocaleDateString("pt-BR")}`
                        : `Garantia vigente até ${gDate.toLocaleDateString("pt-BR")}`}
                    </span>
                  );
                })()}
              </div>
            </div>
            <div className="grid grid-cols-[118px_1fr] gap-1.5 text-[11px]">
              <label className="pt-1 text-slate-400">Observações</label>
              <textarea
                className="sg-input min-h-[48px] px-2 py-1 text-[11px]"
                value={String(form.observacoes || "")}
                onChange={(e) => setField("observacoes", e.target.value)}
              />
            </div>
          </div>

          <div className="sg-panel space-y-1.5 p-3.5">
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-sky-400">
              Hardware &amp; Rede (Coletado pelo Agente)
            </h3>
            {[
              ["Fabricante", host.manufacturer || "—"],
              ["Modelo", host.model || "—"],
              ["Série / Service Tag", host.serial_number || "—"],
              ["CPU", host.cpu_model || "—"],
              ["SO", `${host.os_name || ""} ${host.os_version || ""} (${formatArchLabel(host.arch)})`.trim()],
              ["RAM Total", `${((host.ram_total_mb || 0) / 1024).toFixed(2)} GB`],
              ["HD1 Total / Livre", `${(host.disk_total_gb || 0).toFixed(2)} GB / ${d1.free_gb?.toFixed(2) ?? "—"} GB`],
              ["HD2 Total / Livre", d2.total_gb ? `${d2.total_gb.toFixed(2)} GB / ${d2.free_gb?.toFixed(2) ?? "—"} GB` : "—"],
              ["Host", host.hostname],
              ["Domínio", host.domain || "—"],
              ["Rede", inv.ip_range || host.domain || "—"],
              ["Logon", host.logged_user || "—"],
              ["MAC", host.mac_address || "—"],
              ["TCP/IP", host.ip_address || "—"],
              ["IP Externo", host.external_ip || "—"],
              ["Gateway", inv.gateway || "—"],
              ["Antivírus", inv.antivirus ? `${inv.antivirus}${inv.antivirus_status ? ` (${inv.antivirus_status})` : ""}` : "—"],
              ["Bateria", inv.battery || "N/A"],
              [
                "Monitor 1",
                inv.monitors && inv.monitors[0]
                  ? `${inv.monitors[0].manufacturer || ""} M:${inv.monitors[0].model || "—"} S:${inv.monitors[0].serial || "—"}`.trim()
                  : "—",
              ],
              [
                "Monitor 2",
                inv.monitors && inv.monitors[1]
                  ? `${inv.monitors[1].manufacturer || ""} M:${inv.monitors[1].model || "—"} S:${inv.monitors[1].serial || "—"}`.trim()
                  : "—",
              ],
              ["Versão Agente", host.agent_version || "Sem agente"],
            ].map(([lbl, val]) => (
              <div key={lbl} className="grid grid-cols-[118px_1fr] items-center gap-1.5 text-[11px]">
                <span className="truncate text-slate-400">{lbl}</span>
                <input className="sg-input h-7 px-2 py-0.5 font-mono text-[11px] text-slate-200" value={val} readOnly />
              </div>
            ))}
          </div>
          </div>
        </div>
      )}

      {tab === "softwares" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={async () => {
                try {
                  const res = await api<{ ok: boolean; message: string }>("/api/updates/check", {
                    method: "POST",
                    body: JSON.stringify({ host_ids: [host.id] }),
                  });
                  onToast(res.message);
                  const swRes = await api<{ softwares: SoftwareItem[] }>(`/api/hosts/${encodeURIComponent(host.id)}/softwares`);
                  setSoftwares(swRes.softwares || []);
                } catch (e) {
                  onToast(`Erro ao verificar versões: ${(e as Error).message}`);
                }
              }}
            >
              Verificar Versões
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={() => {
                const lines = ["Software;Versão Instalada;Versão Atual;Classificação;Data instalação;Licenciado;PKey;PID"];
                filteredSoftwares.forEach((s) =>
                  lines.push(
                    [s.software_name, s.version || "", s.latest_version || "", s.classificacao || "", s.data_instalacao || "", s.licenciado ? "Sim" : "Não", s.pkey || "", s.pid || ""]
                      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
                      .join(";")
                  )
                );
                downloadTextFile(`softwares_${host.hostname}.csv`, lines.join("\r\n"), "text/csv;charset=utf-8");
              }}
            >
              <Download size={13} /> CSV
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={async () => {
                const lines = filteredSoftwares.map((s) =>
                  [s.software_name, s.version || "", s.latest_version || "", s.classe || "", s.classificacao || "", s.data_instalacao || "", s.primeiro_inventario || "", s.data_utilizacao || "", s.nivel_uso || "", s.ultimo_processo || "", s.licenciado ? "Sim" : "Não", s.pkey || "", s.pid || ""].join("\t")
                );
                try {
                  await navigator.clipboard.writeText(lines.join("\n"));
                  onToast("Lista de softwares copiada!");
                } catch {
                  onToast("Falha ao copiar.");
                }
              }}
            >
              Copiar
            </button>
            <button type="button" className="sg-btn sg-btn-sm" onClick={() => window.print()}>
              <Printer size={13} /> Imprimir
            </button>
            <span className="sg-badge bg-sky-500/15 text-sky-400">{filteredSoftwares.length} software(s)</span>
            <input
              className="sg-input ml-auto w-64 py-1 text-xs"
              placeholder="Filtrar software, fabricante ou classe..."
              value={swFilter}
              onChange={(e) => setSwFilter(e.target.value)}
            />
          </div>
          <div className="sg-panel">
            <div className="sg-table-wrap overflow-x-auto">
              <table className="w-full min-w-[1320px] text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-900/70 uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Software</th>
                    <th className="px-3 py-2.5">Versão Instalada</th>
                    <th className="px-3 py-2.5">Versão Atual</th>
                    <th className="px-3 py-2.5">Classe</th>
                    <th className="px-3 py-2.5">Classificação</th>
                    <th className="px-3 py-2.5">Data instalação</th>
                    <th className="px-3 py-2.5">1º inventário</th>
                    <th className="px-3 py-2.5">Data utilização</th>
                    <th className="px-3 py-2.5">Nível de uso</th>
                    <th className="px-3 py-2.5">Último processo</th>
                    <th className="px-3 py-2.5">Licenciado</th>
                    <th className="px-3 py-2.5">PKey</th>
                    <th className="px-3 py-2.5">PID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {!filteredSoftwares.length ? (
                    <tr>
                      <td colSpan={13} className="px-4 py-8 text-center text-slate-500">
                        Nenhum software encontrado.
                      </td>
                    </tr>
                  ) : (
                    filteredSoftwares.map((s) => (
                      <tr key={s.software_name} className="hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-medium text-white">
                          <div className="flex items-center gap-1.5">
                            <span>{s.software_name}</span>
                            {s.vendor_url && (
                              <a
                                href={s.vendor_url}
                                target="_blank"
                                rel="noreferrer"
                                title="Site oficial do fabricante"
                                className="text-[10px] text-sky-400 hover:underline"
                              >
                                ↗
                              </a>
                            )}
                          </div>
                          {s.publisher && <div className="text-[11px] font-normal text-slate-500">{s.publisher}</div>}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-300">{s.version || "—"}</td>
                        <td className="px-3 py-2 font-mono">
                          {s.latest_version ? (
                            <div className="flex items-center gap-2">
                              <span
                                title={s.version_source ? `Fonte: ${s.version_source}` : undefined}
                                className={
                                  s.update_available
                                    ? "font-semibold text-amber-300"
                                    : "text-emerald-300"
                                }
                              >
                                {s.latest_version}
                              </span>
                              {s.update_available && host.has_agent && (
                                <button
                                  type="button"
                                  className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-sans text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                                  title="Executar atualização silenciosa neste equipamento"
                                  onClick={async () => {
                                    try {
                                      const res = await api<{ ok: boolean; message: string }>("/api/updates/apply", {
                                        method: "POST",
                                        body: JSON.stringify({
                                          software_name: s.software_name,
                                          winget_id: s.winget_id || "",
                                          host_ids: [host.id],
                                        }),
                                      });
                                      onToast(res.message);
                                    } catch (e) {
                                      onToast(`Erro ao atualizar: ${(e as Error).message}`);
                                    }
                                  }}
                                >
                                  Update
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-500">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-400">{s.classe || "—"}</td>
                        <td className="px-3 py-2">
                          <select
                            className="sg-input py-1 text-xs"
                            value={s.classificacao || "Não gerenciado"}
                            onChange={async (e) => {
                              const val = e.target.value;
                              await api(`/api/hosts/${encodeURIComponent(host.id)}/softwares/${encodeURIComponent(s.software_name)}`, {
                                method: "PATCH",
                                body: JSON.stringify({ classificacao: val }),
                              });
                              setSoftwares((prev) =>
                                prev.map((x) => (x.software_name === s.software_name ? { ...x, classificacao: val } : x))
                              );
                              onToast("Classificação salva!");
                            }}
                          >
                            {SOFTWARE_CLASSES.map((opt) => (
                              <option key={opt}>{opt}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2 text-slate-400">{s.data_instalacao || "—"}</td>
                        <td className="px-3 py-2 text-slate-400">{s.primeiro_inventario || "—"}</td>
                        <td className="px-3 py-2 text-slate-400">{s.data_utilizacao || "—"}</td>
                        <td className="px-3 py-2 text-slate-400">{s.nivel_uso || "0-Não detectado"}</td>
                        <td className="px-3 py-2 font-mono text-slate-400">{s.ultimo_processo || "—"}</td>
                        <td className="px-3 py-2">
                          <select
                            className="sg-input py-1 text-xs"
                            value={s.licenciado ? "true" : "false"}
                            onChange={async (e) => {
                              const val = e.target.value === "true";
                              await api(`/api/hosts/${encodeURIComponent(host.id)}/softwares/${encodeURIComponent(s.software_name)}`, {
                                method: "PATCH",
                                body: JSON.stringify({ licenciado: val }),
                              });
                              setSoftwares((prev) =>
                                prev.map((x) => (x.software_name === s.software_name ? { ...x, licenciado: val } : x))
                              );
                              onToast("Status de licença salvo!");
                            }}
                          >
                            <option value="true">Sim</option>
                            <option value="false">Não</option>
                          </select>
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-400">{s.pkey || "—"}</td>
                        <td className="px-3 py-2 font-mono text-slate-400">{s.pid || "—"}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === "ocorrencias" && (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await api("/api/occurrences", {
                method: "POST",
                body: JSON.stringify({ host_ids: [host.id], tipo: occTipo, titulo: occTitulo, descricao: occDesc }),
              });
              setOccTitulo("");
              setOccDesc("");
              const r = await api<{ occurrences: OccurrenceItem[] }>(`/api/hosts/${encodeURIComponent(host.id)}/occurrences`);
              setOccurrences(r.occurrences || []);
              onToast("Ocorrência registrada!");
            }}
            className="sg-panel space-y-3 p-4"
          >
            <div className="grid gap-3 md:grid-cols-[200px_1fr]">
              <select className="sg-input" value={occTipo} onChange={(e) => setOccTipo(e.target.value)}>
                {["Informação", "Manutenção", "Troca de equipamento", "Incidente", "Auditoria"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <input
                className="sg-input"
                placeholder="Título da ocorrência"
                value={occTitulo}
                onChange={(e) => setOccTitulo(e.target.value)}
                required
              />
            </div>
            <textarea
              className="sg-input min-h-[68px]"
              placeholder="Descrição..."
              value={occDesc}
              onChange={(e) => setOccDesc(e.target.value)}
            />
            <button type="submit" className="sg-btn-primary sg-btn-sm">
              Registrar Ocorrência
            </button>
          </form>
          <div className="sg-panel">
            <div className="sg-panel-header">
              <h3 className="text-sm font-semibold text-white">Histórico ({occurrences.length})</h3>
            </div>
            <div className="divide-y divide-slate-800/70">
              {!occurrences.length ? (
                <div className="py-6 text-center text-sm text-slate-500">Nenhuma ocorrência registrada.</div>
              ) : (
                occurrences.map((o) => (
                  <div key={o.id} className="px-4 py-3 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="sg-badge bg-sky-500/15 text-sky-400">{o.tipo}</span>
                      <strong className="text-white">{o.titulo}</strong>
                      <span className="ml-auto text-xs text-slate-500">{formatTime(o.created_at)}</span>
                    </div>
                    {o.descricao && <div className="mt-1 text-xs text-slate-400">{o.descricao}</div>}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {tab === "processos" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="sg-panel">
            <div className="sg-panel-header">
              <h3 className="text-sm font-semibold text-white">Processos ({(inv.processes || []).length})</h3>
            </div>
            <div className="max-h-[460px] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-900 uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2">PID</th>
                    <th className="px-3 py-2">Nome</th>
                    <th className="px-3 py-2">CPU</th>
                    <th className="px-3 py-2">RAM (MB)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(inv.processes || []).map((p, i) => (
                    <tr key={`${p.pid}-${i}`}>
                      <td className="px-3 py-1.5 font-mono text-slate-400">{p.pid}</td>
                      <td className="px-3 py-1.5 font-medium text-white">{p.name}</td>
                      <td className="px-3 py-1.5 font-mono text-slate-300">{Number(p.cpu_pct || 0).toFixed(1)}%</td>
                      <td className="px-3 py-1.5 font-mono text-slate-300">{Number(p.ram_mb || 0).toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="sg-panel">
            <div className="sg-panel-header">
              <h3 className="text-sm font-semibold text-white">Serviços Ativos ({(inv.running_services || []).length})</h3>
            </div>
            <div className="max-h-[460px] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-900 uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2">Serviço</th>
                    <th className="px-3 py-2">Descrição</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(inv.running_services || []).map((s, i) => (
                    <tr key={`${s.name}-${i}`}>
                      <td className="px-3 py-1.5 font-mono text-slate-200">{s.name}</td>
                      <td className="px-3 py-1.5 text-slate-400">{s.display_name || "—"}</td>
                      <td className="px-3 py-1.5">
                        <StatusBadge status={s.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === "performance" && perf && (
        <div className="space-y-4">
          <div className="sg-panel flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <div className="text-xs uppercase text-slate-400">
                {host.classe || "DESKTOP"}: {host.alias || host.hostname}
              </div>
              <div className="text-xl font-bold text-white">
                Performance relativa:{" "}
                <span
                  className={
                    perf.performance_label.startsWith("3")
                      ? "text-rose-400"
                      : perf.performance_label.startsWith("2")
                      ? "text-amber-400"
                      : "text-emerald-400"
                  }
                >
                  {perf.performance_label.replace(/^\d-/, "")}
                </span>
              </div>
              <div className="text-xs text-slate-400">
                {perf.performance_desc} ({perf.samples} amostras nos últimos {perf.days} dias)
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={perf15}
                onChange={(e) => setPerf15(e.target.checked)}
                className="accent-emerald-500"
              />
              Últimos 15 dias
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="sg-panel flex flex-col items-center p-4">
              <div className="text-xs text-slate-400">Média CPU (%)</div>
              <SvgGauge pct={perf.avg_cpu_pct} label="CPU" color="#2997ff" />
            </div>
            <div className="sg-panel flex flex-col items-center p-4">
              <div className="text-xs text-slate-400">Média RAM (%)</div>
              <SvgGauge pct={perf.avg_ram_pct} label="RAM" color="#06d6c7" />
            </div>
            <div className="sg-panel flex flex-col items-center justify-center p-4">
              <div className="text-xs text-slate-400">Saúde do disco</div>
              <div className="my-4 text-4xl font-bold text-emerald-400">{perf.disk_health_pct.toFixed(0)}%</div>
              <div className="text-xs text-slate-500">{perf.disk_health_pct >= 80 ? "Boa" : "Atenção"}</div>
            </div>
            <div className="sg-panel flex flex-col items-center p-4">
              <div className="text-xs text-slate-400">HD livre</div>
              <SvgDonutFree freePct={perf.disk_free_pct} />
              <div className="text-[11px] text-slate-500">
                {perf.disk_free_gb.toFixed(1)} GB de {perf.disk_total_gb.toFixed(1)} GB
              </div>
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="sg-panel p-4">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">CPU/RAM por Hora (%)</h3>
                <span className="text-xs text-slate-400">
                  <span className="text-sky-400">■</span> CPU &nbsp;<span className="text-emerald-400">■</span> RAM
                </span>
              </div>
              <SvgGroupedBarChart items={perf.hourly} />
            </div>
            <div className="sg-panel p-4">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">CPU/RAM por Dia (%)</h3>
                <span className="text-xs text-slate-400">
                  <span className="text-sky-400">■</span> CPU &nbsp;<span className="text-emerald-400">■</span> RAM
                </span>
              </div>
              <SvgGroupedBarChart items={perf.weekday} />
            </div>
          </div>
        </div>
      )}

      {tab === "dossie" && (() => {
        const freePct = Math.max(0, 100 - (host.last_disk_pct || 0)).toFixed(0);
        const batInfo = inv.battery_info || {};
        const osDet = inv.os_details || {};
        const ramSlots = inv.ram_slots || [];
        const physDisks = inv.physical_disks || [];
        const disksList = inv.disks || [];
        const rawIfacesList = inv.interfaces || [];
        const ifaceKey = (ifc: { name?: string; mac?: string; ip?: string }) =>
          `${ifc.name || ""}|${ifc.mac || ifc.ip || ""}`;
        const isVirtualOrInactive = (ifc: { name?: string; ip?: string }) => {
          const name = String(ifc.name || "").toLowerCase();
          const ip = String(ifc.ip || "").trim();
          if (!ip || ip === "0.0.0.0" || ip === "::1" || ip.startsWith("127.") || ip.startsWith("169.254.")) return true;
          if (
            name.includes("loopback") ||
            name.includes("bluetooth") ||
            name.includes("vethernet") ||
            name.includes("conexão local*") ||
            name.includes("local area connection*") ||
            name.includes("isatap") ||
            name.includes("teredo")
          ) {
            return true;
          }
          return false;
        };
        const activeIfacesDefaultKeys = rawIfacesList
          .filter((ifc) => !isVirtualOrInactive(ifc))
          .map(ifaceKey);
        const effectiveIfaceKeys = monitoredAdapters ?? activeIfacesDefaultKeys;
        const toggleMonitoredAdapter = (k: string) => {
          const next = effectiveIfaceKeys.includes(k)
            ? effectiveIfaceKeys.filter((x) => x !== k)
            : [...effectiveIfaceKeys, k];
          setMonitoredAdapters(next);
          try {
            window.localStorage.setItem(`sg_mon_ifaces_${hostId}`, JSON.stringify(next));
          } catch {}
        };
        const ifacesList = rawIfacesList.filter((ifc) => effectiveIfaceKeys.includes(ifaceKey(ifc)));
        const fixMojibake = (s: string) =>
          s
            .replace(/Usu\uFFFDrio/gi, "Usuário")
            .replace(/^\uFFFDudio/i, "Áudio")
            .replace(/\uFFFDudio/gi, "Áudio");
        const profilesList = (inv.user_profiles || []).map((p) => ({
          ...p,
          privilege: fixMojibake(String(p.privilege || "")),
        }));
        const printersList = inv.printers || [];
        const printerKey = (p: { name?: string; port?: string }) => `${p.name || ""}|${p.port || ""}`;
        const defaultPrinterKeys = printersList.slice(0, 2).map(printerKey);
        const effectivePrinterKeys = monitoredPrinters ?? defaultPrinterKeys;
        const toggleMonitoredPrinter = (k: string) => {
          const next = effectivePrinterKeys.includes(k)
            ? effectivePrinterKeys.filter((x) => x !== k)
            : [...effectivePrinterKeys, k];
          setMonitoredPrinters(next);
          try {
            window.localStorage.setItem(`sg_mon_printers_${hostId}`, JSON.stringify(next));
          } catch {}
        };
        const visiblePrintersList = printersList.filter((p) => effectivePrinterKeys.includes(printerKey(p)));
        const audioList = (inv.audio_devices || []).map((a) => fixMojibake(String(a || "")));
        const gpusList = inv.gpus || [];
        const monitorsList = inv.monitors || [];
        const procsList = inv.processes || [];
        const bootStr = inv.boot_time ? formatTime(inv.boot_time) : "—";
        const ramSlotSummary = ramSlots.length
          ? ramSlots.map((s) => `${s.size_gb ?? "?"}GB${s.type ? " " + s.type : ""}${s.speed ? "-" + s.speed : ""}`).join(", ")
          : "—";
        const ramSerialSummary = ramSlots.some((s) => s.serial)
          ? ramSlots.map((s) => s.serial || "—").join(", ")
          : "—";

        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3 text-xs text-slate-300 print:hidden">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={dossierOpts.softwares}
                  onChange={(e) => setDossierOpts((p) => ({ ...p, softwares: e.target.checked }))}
                />
                Incluir softwares ({softwares.length})
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={dossierOpts.ocorrencias}
                  onChange={(e) => setDossierOpts((p) => ({ ...p, ocorrencias: e.target.checked }))}
                />
                Incluir ocorrências ({occurrences.length})
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={dossierOpts.processos}
                  onChange={(e) => setDossierOpts((p) => ({ ...p, processos: e.target.checked }))}
                />
                Incluir processos ({procsList.length})
              </label>
            </div>

            <div className="sg-panel space-y-5 p-6">
              <div>
                <h2 className="text-xl font-bold text-white">
                  {host.classe || "DESKTOP"}: {host.alias || host.hostname}
                </h2>
                <div className="mt-0.5 text-xs text-slate-500">
                  Emitido em {new Date().toLocaleString("pt-BR")} · ID: <span className="font-mono">{host.id}</span>
                </div>
              </div>

              <div className="grid gap-5 md:grid-cols-2">
                <div className="space-y-1 text-xs text-slate-300">
                  <h4 className="mb-2 border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Identificação</h4>
                  <div>Nome: <strong className="text-white">{host.alias || host.hostname}</strong></div>
                  <div>Classe: <strong className="text-white">{host.classe || "DESKTOP"}</strong></div>
                  <div>Patrimônio: <strong className="text-white">{host.patrimonio || "—"}</strong></div>
                  <div>Código QR / Barras / RFID: <strong className="font-mono text-white">{[host.codigo_qr, host.codigo_barras, host.codigo_rfid].filter(Boolean).join(" / ") || "—"}</strong></div>
                  <div>Local: <strong className="text-white">{host.local_nome || host.group_name || "—"}</strong></div>
                  <div>Departamento / Subdepto: <strong className="text-white">{[host.departamento, host.subdepartamento].filter(Boolean).join(" / ") || "—"}</strong></div>
                  <div>Pessoa: <strong className="text-white">{host.pessoa || "—"}</strong></div>
                  <div>Vínculo: <strong className="text-white">{host.vinculo || "Automático"}</strong></div>
                  <div>Responsável: <strong className="text-white">{host.responsavel || "—"}</strong></div>
                  <div>Local Físico (Cidade): <strong className="text-white">{host.local_fisico || "—"}</strong></div>
                  <div>Status: <strong className="text-white">{host.asset_status || "—"}</strong></div>
                </div>

                <div className="space-y-1 text-xs text-slate-300">
                  <h4 className="mb-2 border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Placa Mãe / BIOS</h4>
                  <div>Placa mãe: <strong className="text-white">{mb.manufacturer || host.manufacturer || "—"}</strong></div>
                  <div>Modelo: <strong className="text-white">{mb.model || host.model || "—"}</strong></div>
                  <div>Versão: <strong className="text-white">{mb.version || "—"}</strong></div>
                  <div>Data da BIOS: <strong className="text-white">{mb.bios_date || "—"}</strong></div>
                  <div>Série: <strong className="font-mono text-white">{mb.serial || host.serial_number || "—"}</strong></div>
                  <div>BIOS: <strong className="font-mono text-white">{mb.bios || "—"}</strong></div>
                  <div>Secure boot: <strong className="text-white">{mb.secure_boot || "—"}</strong></div>
                </div>

                <div className="space-y-1 text-xs text-slate-300">
                  <h4 className="mb-2 border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Rede</h4>
                  <div>Host: <strong className="font-mono text-white">{host.hostname}</strong></div>
                  <div>Domínio: <strong className="text-white">{host.domain || "—"}</strong></div>
                  <div>Logon: <strong className="font-mono text-white">{host.logged_user || "—"}</strong></div>
                  <div>MAC: <strong className="font-mono text-white">{host.mac_address || "—"}</strong></div>
                  <div>Gateway: <strong className="font-mono text-white">{inv.gateway || "—"}</strong></div>
                  <div>TCP/IP: <strong className="font-mono text-white">{host.ip_address || "—"}</strong></div>
                  <div>Faixa de IP: <strong className="font-mono text-white">{inv.ip_range || "—"}</strong></div>
                  <div>IP externo: <strong className="font-mono text-white">{host.external_ip || "—"}</strong></div>
                  <div>Host externo: <strong className="font-mono text-white">{inv.external_host || "—"}</strong></div>
                </div>

                <div className="space-y-1 text-xs text-slate-300">
                  <h4 className="mb-2 border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Sistema Interno &amp; CPU</h4>
                  <div>Fabricante: <strong className="text-white">{host.manufacturer || "—"}</strong></div>
                  <div>Modelo: <strong className="text-white">{host.model || "—"}</strong></div>
                  <div>Série: <strong className="font-mono text-white">{host.serial_number || "—"}</strong></div>
                  <div>CPU: <strong className="text-white">{host.cpu_model || "—"}</strong></div>
                  <div>
                    Processadores: <strong className="text-white">{inv.cpu_physical_count || 1}</strong> · Núcleos:{" "}
                    <strong className="text-white">{host.cpu_cores || 0}</strong> · Temperatura (°C):{" "}
                    <strong className="text-white">{inv.cpu_temp_c != null ? `${inv.cpu_temp_c}°C` : "—"}</strong>
                  </div>
                </div>

                <div className="space-y-1 text-xs text-slate-300">
                  <h4 className="mb-2 border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Inventário &amp; Bateria</h4>
                  <div>Situação: <strong className="text-white">{host.situacao || "Novo"}</strong></div>
                  <div>Data de inclusão: <strong className="text-white">{formatTime(host.first_seen)}</strong></div>
                  <div>Último inventário: <strong className="text-white">{formatTime(host.last_seen)}</strong></div>
                  <div>Data de inicialização: <strong className="text-white">{bootStr}</strong></div>
                  <div>Versão do agente: <strong className="font-mono text-white">{host.agent_version || "2.0.0"}</strong></div>
                  <div>Geolocalização ativada: <strong className="text-white">{inv.geolocation_enabled || "—"}</strong></div>
                  <div>Bateria: <strong className="text-white">{inv.battery || "N/A"}</strong></div>
                  <div>Fabricante bateria: <strong className="text-white">{batInfo.manufacturer || "—"}</strong></div>
                  <div>Série bateria: <strong className="font-mono text-white">{batInfo.serial || "—"}</strong></div>
                  <div>Saúde da bateria (%): <strong className="text-white">{batInfo.health_pct != null ? `${batInfo.health_pct}%` : "—"}</strong></div>
                </div>

                <div className="space-y-1 text-xs text-slate-300">
                  <h4 className="mb-2 border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">SO, Armazenamento &amp; RAM</h4>
                  <div>SO: <strong className="text-white">{host.os_name} {host.os_version} ({formatArchLabel(host.arch)})</strong></div>
                  <div>PKey: <strong className="font-mono text-white">{osDet.pkey_masked || "—"}</strong></div>
                  <div>Data de instalação SO: <strong className="text-white">{osDet.install_date || "—"}</strong></div>
                  <div>Auto update: <strong className="text-white">{osDet.auto_update || "—"}</strong></div>
                  <div>Antivírus: <strong className="text-white">{inv.antivirus ? `${inv.antivirus}${inv.antivirus_status ? ` (${inv.antivirus_status})` : ""}` : "—"}</strong></div>
                  <div>HD total (GB): <strong className="text-white">{(host.disk_total_gb || 0).toFixed(1)}</strong> · HD livre (%): <strong className="text-white">{freePct}%</strong></div>
                  <div>RAM: <strong className="text-white">{((host.ram_total_mb || 0) / 1024).toFixed(0)} GB</strong></div>
                  <div>Slot: <strong className="text-white">({ramSlotSummary})</strong></div>
                  <div>Série da RAM: <strong className="font-mono text-white">({ramSerialSummary})</strong></div>
                </div>
              </div>

              {/* Tabela Disco Físico */}
              <div className="space-y-1.5 text-xs">
                <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Discos Físicos ({physDisks.length})</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr><th className="py-1.5 pr-3">Disco</th><th className="py-1.5 pr-3">Tipo</th><th className="py-1.5 pr-3">Série</th><th className="py-1.5 pr-3">Tamanho (GB)</th><th className="py-1.5">Saúde (%)</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {!physDisks.length ? <tr><td colSpan={5} className="py-2 text-slate-500">Sem discos físicos detalhados.</td></tr> : physDisks.map((d, i) => (
                        <tr key={i}><td className="py-1.5 pr-3 text-white">{d.model || "—"}</td><td className="py-1.5 pr-3">{d.media_type || "—"}</td><td className="py-1.5 pr-3 font-mono">{d.serial || "—"}</td><td className="py-1.5 pr-3">{d.size_gb ?? "—"}</td><td className="py-1.5">{d.health_pct != null ? `${d.health_pct}%` : "—"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Tabela Unidades / BitLocker */}
              <div className="space-y-1.5 text-xs">
                <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Unidades / Partições ({disksList.length})</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr><th className="py-1.5 pr-3">Unidade</th><th className="py-1.5 pr-3">Tipo</th><th className="py-1.5 pr-3">Partição</th><th className="py-1.5 pr-3">BitLocker</th><th className="py-1.5 pr-3">Total (GB)</th><th className="py-1.5">Livre (GB)</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {!disksList.length ? <tr><td colSpan={6} className="py-2 text-slate-500">Sem partições registradas.</td></tr> : disksList.map((d, i) => (
                        <tr key={i}><td className="py-1.5 pr-3 font-mono text-white">{d.mountpoint || d.device || "—"}</td><td className="py-1.5 pr-3">{d.type || "FIXED"}</td><td className="py-1.5 pr-3">{d.fstype || "—"}</td><td className="py-1.5 pr-3">{d.bitlocker || "—"}</td><td className="py-1.5 pr-3">{Number(d.total_gb || 0).toFixed(1)}</td><td className="py-1.5">{Number(d.free_gb || 0).toFixed(1)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Tabela Adaptadores de Rede */}
              <div className="space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-1">
                  <h4 className="font-semibold uppercase tracking-wide text-emerald-400">
                    Adaptadores de Rede Monitorados ({ifacesList.length}/{rawIfacesList.length})
                  </h4>
                  {rawIfacesList.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setAdapterPickerOpen((v) => !v)}
                      className="no-print text-[11px] font-medium text-sky-400 hover:underline"
                    >
                      {adapterPickerOpen ? "Fechar seleção" : "+ Adicionar / Monitorar"}
                    </button>
                  )}
                </div>
                {adapterPickerOpen && (
                  <div className="no-print rounded-lg border border-slate-700/80 bg-slate-900/80 p-2.5">
                    <div className="mb-1.5 text-[11px] text-slate-400">
                      Selecione quais adaptadores deseja monitorar neste ativo:
                    </div>
                    <div className="grid gap-1 sm:grid-cols-2">
                      {rawIfacesList.map((ifc, i) => {
                        const k = ifaceKey(ifc);
                        const checked = effectiveIfaceKeys.includes(k);
                        return (
                          <label
                            key={i}
                            className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[11px] ${
                              checked ? "bg-emerald-500/10 text-emerald-200" : "text-slate-400 hover:bg-slate-800/60"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleMonitoredAdapter(k)}
                              className="accent-emerald-500"
                            />
                            <span className="truncate">{ifc.name || "—"}</span>
                            <span className="ml-auto shrink-0 font-mono text-[10px] text-slate-500">
                              {ifc.ip || "—"}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr><th className="py-1.5 pr-3">Adaptador</th><th className="py-1.5 pr-3">MAC</th><th className="py-1.5">TCP/IP</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {!ifacesList.length ? <tr><td colSpan={3} className="py-2 text-slate-500">Nenhum adaptador selecionado para monitorar.</td></tr> : ifacesList.map((ifc, i) => (
                        <tr key={i}><td className="py-1.5 pr-3 text-white">{ifc.name || "—"}</td><td className="py-1.5 pr-3 font-mono">{ifc.mac || "—"}</td><td className="py-1.5 font-mono">{ifc.ip || "0.0.0.0"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="grid gap-5 md:grid-cols-2">
                <div className="space-y-1.5 text-xs">
                  <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Perfil / Privilégio ({profilesList.length})</h4>
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400"><tr><th className="py-1">Perfil</th><th className="py-1">Privilégio</th></tr></thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {!profilesList.length ? <tr><td colSpan={2} className="py-2 text-slate-500">Não coletado.</td></tr> : profilesList.map((u, i) => (
                        <tr key={i}><td className="py-1 font-mono text-white">{u.name}</td><td className="py-1">{u.privilege || "Usuário"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-1">
                    <h4 className="font-semibold uppercase tracking-wide text-emerald-400">
                      Impressoras Monitoradas ({visiblePrintersList.length}/{printersList.length})
                    </h4>
                    {printersList.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setPrinterPickerOpen((v) => !v)}
                        className="no-print text-[11px] font-medium text-sky-400 hover:underline"
                      >
                        {printerPickerOpen ? "Fechar seleção" : "+ Adicionar / Monitorar"}
                      </button>
                    )}
                  </div>
                  {printerPickerOpen && (
                    <div className="no-print rounded-lg border border-slate-700/80 bg-slate-900/80 p-2.5">
                      <div className="mb-1.5 text-[11px] text-slate-400">
                        Selecione quais impressoras deseja monitorar:
                      </div>
                      <div className="space-y-1">
                        {printersList.map((p, i) => {
                          const k = printerKey(p);
                          const checked = effectivePrinterKeys.includes(k);
                          return (
                            <label
                              key={i}
                              className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[11px] ${
                                checked ? "bg-emerald-500/10 text-emerald-200" : "text-slate-400 hover:bg-slate-800/60"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleMonitoredPrinter(k)}
                                className="accent-emerald-500"
                              />
                              <span className="truncate">{p.name}</span>
                              <span className="ml-auto shrink-0 font-mono text-[10px] text-slate-500">
                                {p.port || "—"}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400"><tr><th className="py-1">Impressora</th><th className="py-1">Porta</th></tr></thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {!visiblePrintersList.length ? <tr><td colSpan={2} className="py-2 text-slate-500">Nenhuma impressora selecionada.</td></tr> : visiblePrintersList.map((p, i) => (
                        <tr key={i}><td className="py-1 text-white">{p.name}</td><td className="py-1 font-mono">{p.port || "—"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-1.5 text-xs">
                  <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Vídeo ({gpusList.length})</h4>
                  {!gpusList.length ? <div className="text-slate-500">Não coletado.</div> : gpusList.map((g, i) => (
                    <div key={i} className="text-white">{g.name}{g.vram_mb ? ` (${g.vram_mb} MB)` : ""}</div>
                  ))}
                </div>

                <div className="space-y-1.5 text-xs">
                  <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Placa de Som ({audioList.length})</h4>
                  {!audioList.length ? <div className="text-slate-500">Não coletado.</div> : audioList.map((a, i) => (
                    <div key={i} className="text-white">{a}</div>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 text-xs">
                <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Monitores ({monitorsList.length})</h4>
                <table className="w-full text-left">
                  <thead className="border-b border-slate-800 text-slate-400"><tr><th className="py-1 pr-3">Monitor</th><th className="py-1 pr-3">Modelo</th><th className="py-1 pr-3">Série</th><th className="py-1">Data</th></tr></thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {!monitorsList.length ? <tr><td colSpan={4} className="py-2 text-slate-500">Nenhum monitor detectado.</td></tr> : monitorsList.map((m, i) => (
                      <tr key={i}><td className="py-1 pr-3 text-white">{m.manufacturer || "—"}</td><td className="py-1 pr-3">{m.model || "—"}</td><td className="py-1 pr-3 font-mono">{m.serial || "—"}</td><td className="py-1">{m.date || "—"}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {dossierOpts.softwares && (
                <div className="space-y-1.5 text-xs">
                  <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Softwares Instalados ({softwares.length})</h4>
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400"><tr><th className="py-1">Nome</th><th className="py-1">Versão</th><th className="py-1">Classificação</th><th className="py-1">Instalação</th></tr></thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {softwares.map((s) => (
                        <tr key={s.software_name}><td className="py-1 text-white">{s.software_name}</td><td className="py-1 font-mono">{s.version || "—"}</td><td className="py-1">{s.classificacao || "—"}</td><td className="py-1">{s.data_instalacao || "—"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {dossierOpts.ocorrencias && (
                <div className="space-y-1.5 text-xs">
                  <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Ocorrências ({occurrences.length})</h4>
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400"><tr><th className="py-1">Data</th><th className="py-1">Tipo</th><th className="py-1">Título</th><th className="py-1">Autor</th></tr></thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {occurrences.map((o) => (
                        <tr key={o.id}><td className="py-1">{formatTime(o.created_at)}</td><td className="py-1">{o.tipo}</td><td className="py-1 text-white">{o.titulo}</td><td className="py-1">{o.autor}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {dossierOpts.processos && (
                <div className="space-y-1.5 text-xs">
                  <h4 className="border-b border-slate-800 pb-1 font-semibold uppercase tracking-wide text-emerald-400">Processos ({procsList.length})</h4>
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-800 text-slate-400"><tr><th className="py-1">PID</th><th className="py-1">Nome</th><th className="py-1">CPU%</th><th className="py-1">RAM (MB)</th></tr></thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {procsList.map((p, i) => (
                        <tr key={`${p.pid}-${i}`}><td className="py-1 font-mono">{p.pid}</td><td className="py-1 text-white">{p.name}</td><td className="py-1">{p.cpu_pct}%</td><td className="py-1">{p.ram_mb}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {historyItems !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setHistoryItems(null)}
        >
          <div className="sg-panel w-full max-w-2xl max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="sg-panel-header">
              <h3 className="text-sm font-semibold text-white">Histórico de Alterações</h3>
              <button type="button" className="sg-btn sg-btn-sm" onClick={() => setHistoryItems(null)}>
                Fechar
              </button>
            </div>
            <div className="p-4">
              {!historyItems.length ? (
                <div className="py-6 text-center text-sm text-slate-500">Nenhuma alteração registrada.</div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2">Data</th>
                      <th className="py-2">Campo</th>
                      <th className="py-2">Anterior</th>
                      <th className="py-2">Novo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {historyItems.map((x) => (
                      <tr key={x.id}>
                        <td className="py-2 text-slate-400">{formatTime(x.created_at)}</td>
                        <td className="py-2 font-semibold text-white">{x.campo}</td>
                        <td className="py-2 text-slate-500">{x.valor_anterior || "—"}</td>
                        <td className="py-2 text-emerald-400">{x.valor_novo || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
