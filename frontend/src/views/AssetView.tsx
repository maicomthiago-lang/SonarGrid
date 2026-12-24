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
  onBack,
  onSaved,
  onToast,
}: {
  hostId: string;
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
  const [occTipo, setOccTipo] = useState("Informação");
  const [occTitulo, setOccTitulo] = useState("");
  const [occDesc, setOccDesc] = useState("");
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
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="sg-panel space-y-2.5 p-5">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sky-400">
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
              <div key={key} className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
                <label className="text-slate-400">{lbl}</label>
                <input
                  className="sg-input py-1.5 text-xs"
                  value={String(form[key] ?? "")}
                  onChange={(e) => setField(key, e.target.value)}
                />
              </div>
            ))}
            <div className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
              <label className="text-slate-400">Situação</label>
              <select
                className="sg-input py-1.5 text-xs"
                value={String(form.situacao || "Novo")}
                onChange={(e) => setField("situacao", e.target.value)}
              >
                {SITUACOES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
              <label className="text-slate-400">Classe</label>
              <select
                className="sg-input py-1.5 text-xs"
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
                        backgroundColor: depr.pct >= 100 ? "#f43f5e" : "#38bdf8",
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
            </div>
            <div className="grid grid-cols-[135px_1fr] gap-2 text-xs">
              <label className="pt-1.5 text-slate-400">Observações</label>
              <textarea
                className="sg-input min-h-[70px] py-1.5 text-xs"
                value={String(form.observacoes || "")}
                onChange={(e) => setField("observacoes", e.target.value)}
              />
            </div>
          </div>

          <div className="sg-panel space-y-2.5 p-5">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sky-400">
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
              ["Logon", host.logged_user || "—"],
              ["MAC", host.mac_address || "—"],
              ["TCP/IP", host.ip_address || "—"],
              ["IP Externo", host.external_ip || "—"],
              ["Gateway", inv.gateway || "—"],
              ["Antivírus", inv.antivirus || "—"],
              ["Bateria", inv.battery || "N/A"],
              ["Versão Agente", host.agent_version || "Sem agente"],
            ].map(([lbl, val]) => (
              <div key={lbl} className="grid grid-cols-[135px_1fr] items-center gap-2 text-xs">
                <span className="text-slate-400">{lbl}</span>
                <input className="sg-input py-1.5 font-mono text-xs text-slate-200" value={val} readOnly />
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "softwares" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={() => {
                const lines = ["Software;Versão;Classificação;Data instalação;Licenciado;PKey;PID"];
                filteredSoftwares.forEach((s) =>
                  lines.push(
                    [s.software_name, s.version || "", s.classificacao || "", s.data_instalacao || "", s.licenciado ? "Sim" : "Não", s.pkey || "", s.pid || ""]
                      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
                      .join(";")
                  )
                );
                downloadTextFile(`softwares_${host.hostname}.csv`, lines.join("\r\n"), "text/csv;charset=utf-8");
              }}
            >
              <Download size={13} /> CSV
            </button>
            <span className="sg-badge bg-sky-500/15 text-sky-400">{softwares.length} software(s)</span>
            <input
              className="sg-input ml-auto w-64 py-1 text-xs"
              placeholder="Filtrar software, fabricante ou classe..."
              value={swFilter}
              onChange={(e) => setSwFilter(e.target.value)}
            />
          </div>
          <div className="sg-panel">
            <div className="sg-table-wrap overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-900/70 uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Software</th>
                    <th className="px-3 py-2.5">Versão</th>
                    <th className="px-3 py-2.5">Classificação</th>
                    <th className="px-3 py-2.5">Data instalação</th>
                    <th className="px-3 py-2.5">1º inventário</th>
                    <th className="px-3 py-2.5">Licenciado</th>
                    <th className="px-3 py-2.5">PKey</th>
                    <th className="px-3 py-2.5">PID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {!filteredSoftwares.length ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        Nenhum software encontrado.
                      </td>
                    </tr>
                  ) : (
                    filteredSoftwares.map((s) => (
                      <tr key={s.software_name} className="hover:bg-slate-800/40">
                        <td className="px-3 py-2 font-medium text-white">
                          {s.software_name}
                          {s.publisher && <div className="text-[11px] font-normal text-slate-500">{s.publisher}</div>}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-400">{s.version || "—"}</td>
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
              <SvgGauge pct={perf.avg_cpu_pct} label="CPU" color="#10b981" />
            </div>
            <div className="sg-panel flex flex-col items-center p-4">
              <div className="text-xs text-slate-400">Média RAM (%)</div>
              <SvgGauge pct={perf.avg_ram_pct} label="RAM" color="#38bdf8" />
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

      {tab === "dossie" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="sg-panel space-y-2 p-5 text-sm">
            <h3 className="mb-2 text-xs font-semibold uppercase text-emerald-400">SO &amp; Segurança</h3>
            <div>
              SO: <strong>{host.os_name} {host.os_version} ({formatArchLabel(host.arch)})</strong>
            </div>
            <div>Antivírus: <strong>{inv.antivirus || "—"}</strong></div>
            <div>HD Total: <strong>{(host.disk_total_gb || 0).toFixed(1)} GB</strong></div>
            <div>RAM Total: <strong>{((host.ram_total_mb || 0) / 1024).toFixed(2)} GB</strong></div>
            <div>
              Slots RAM:{" "}
              <strong>
                {(inv.ram_slots || []).map((s) => `${s.size_gb}GB ${s.speed}MHz`).join(", ") || "—"}
              </strong>
            </div>
          </div>
          <div className="sg-panel space-y-2 p-5 text-sm">
            <h3 className="mb-2 text-xs font-semibold uppercase text-emerald-400">Hardware &amp; BIOS</h3>
            <div>Fabricante: <strong>{host.manufacturer || "—"}</strong></div>
            <div>Modelo: <strong>{host.model || "—"}</strong></div>
            <div>Serial / Tag: <strong className="font-mono">{host.serial_number || "—"}</strong></div>
            <div>Placa-mãe: <strong>{mb.manufacturer || ""} {mb.model || "—"}</strong></div>
            <div>BIOS: <strong className="font-mono">{mb.bios || "—"}</strong></div>
          </div>
        </div>
      )}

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
