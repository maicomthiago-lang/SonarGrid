export type ViewId =
  | "overview"
  | "dashboard"
  | "hosts"
  | "software"
  | "updates"
  | "asset"
  | "discovery"
  | "reports"
  | "tasks"
  | "agent"
  | "addons"
  | "admin"
  | "billing";

export type AssetTabId =
  | "principal"
  | "ocorrencias"
  | "softwares"
  | "processos"
  | "performance"
  | "dossie";

export interface AppConfig {
  name: string;
  version: string;
  mode: "inventory" | "full";
  enable_remote_tasks: boolean;
  msi_available_locally: boolean;
  msi_download_url: string;
}

export interface HostDisk {
  device?: string;
  mountpoint?: string;
  fstype?: string;
  type?: string;
  bitlocker?: string;
  total_gb?: number;
  used_gb?: number;
  free_gb?: number;
  percent?: number;
}

export interface HostInterface {
  name?: string;
  ip?: string;
  netmask?: string;
  mac?: string;
  is_up?: boolean;
  speed_mbps?: number;
}

export interface HostProcess {
  pid?: number;
  name?: string;
  user?: string;
  cpu_pct?: number;
  ram_mb?: number;
}

export interface HostService {
  name?: string;
  display_name?: string;
  status?: string;
}

export interface PhysicalDisk {
  model?: string;
  media_type?: string;
  serial?: string;
  size_gb?: number | string;
  health_pct?: number | null;
}

export interface HostMonitor {
  manufacturer?: string;
  model?: string;
  serial?: string;
  date?: string;
}

export interface HostInventory {
  device_class?: string;
  boot_time?: number;
  motherboard?: {
    manufacturer?: string;
    model?: string;
    version?: string;
    serial?: string;
    bios?: string;
    bios_date?: string;
    secure_boot?: string;
  };
  battery?: string;
  battery_info?: {
    status?: string;
    percent?: number | null;
    manufacturer?: string;
    serial?: string;
    health_pct?: number | null;
  };
  gateway?: string;
  ip_range?: string;
  external_host?: string;
  geolocation_enabled?: string;
  antivirus?: string;
  antivirus_status?: string;
  os_details?: {
    pkey_masked?: string;
    product_id?: string;
    install_date?: string;
    auto_update?: string;
  };
  cpu_physical_count?: number;
  cpu_temp_c?: number | null;
  ram_slots?: { size_gb?: number; speed?: number; type?: string; serial?: string; slot?: string }[];
  physical_disks?: PhysicalDisk[];
  user_profiles?: { name?: string; privilege?: string }[];
  printers?: { name?: string; port?: string }[];
  audio_devices?: string[];
  gpus?: { name?: string; vram_mb?: number | null }[];
  monitors?: HostMonitor[];
  disks?: HostDisk[];
  interfaces?: HostInterface[];
  installed_software?: { name: string; version?: string; publisher?: string; install_date?: string; source?: string }[];
  running_services?: HostService[];
  processes?: HostProcess[];
}

export interface Host {
  id: string;
  hostname: string;
  alias?: string | null;
  ip_address?: string;
  mac_address?: string;
  external_ip?: string;
  os_name?: string;
  os_version?: string;
  arch?: string;
  cpu_model?: string;
  cpu_cores?: number;
  ram_total_mb?: number;
  disk_total_gb?: number;
  uptime_seconds?: number;
  agent_version?: string;
  update_status?: "up_to_date" | "pending" | "outdated" | null;
  update_sent_at?: number | null;
  group_name?: string;
  last_cpu_pct?: number;
  last_ram_pct?: number;
  last_disk_pct?: number;
  manufacturer?: string;
  model?: string;
  serial_number?: string;
  domain?: string;
  logged_user?: string;
  software_count?: number;
  situacao?: string;
  classe?: string;
  patrimonio?: string;
  codigo_qr?: string;
  codigo_barras?: string;
  codigo_rfid?: string;
  local_nome?: string;
  departamento?: string;
  subdepartamento?: string;
  pessoa?: string;
  vinculo?: string;
  responsavel?: string;
  local_fisico?: string;
  asset_status?: string;
  observacoes?: string;
  data_compra?: string;
  nota_fiscal?: string;
  valor_compra?: string;
  custo_anual?: string;
  meses_depreciacao?: number;
  residuo?: string;
  data_garantia?: string;
  garantia_estendida?: string;
  performance_label?: string;
  disk_health_pct?: number;
  first_seen?: number;
  last_seen?: number;
  status: "online" | "offline";
  has_agent: boolean;
  tenant_id?: string;
  inventory?: HostInventory;
  extra?: Record<string, unknown>;
}

export interface OverviewAlert {
  severity: "critical" | "warning";
  host_id: string;
  host_name: string;
  message: string;
}

export interface OverviewStats {
  hosts_total: number;
  hosts_online: number;
  hosts_offline: number;
  avg_cpu_pct: number;
  avg_ram_pct: number;
  avg_disk_pct: number;
  pending_tasks: number;
  failed_tasks: number;
  total_tasks: number;
  discovered_count: number;
  os_breakdown: Record<string, number>;
  alerts: OverviewAlert[];
}

export interface DiscoveryResult {
  ip_address: string;
  hostname?: string;
  mac_address?: string;
  vendor?: string;
  model?: string;
  serial_number?: string;
  device_type?: string;
  http_title?: string;
  subnet?: string;
  domain?: string;
  group_location?: string;
  first_discovered_at?: number | null;
  last_direct_scan?: number | null;
  last_indirect_scan?: number | null;
  discovered_at?: number | null;
  scan_issue?: string;
  is_alive: boolean;
  open_ports: number[];
  latency_ms?: number | null;
  reported_by_host_id?: string;
  has_agent: boolean;
  agent_host_id?: string | null;
  agent_status?: string | null;
  agent_hostname?: string | null;
  asset_host_id?: string | null;
}

export type DiscoveryStatusFilter = "all" | "7d" | "24h";
export type DiscoveryIssueFilter =
  | ""
  | "never_scanned_os"
  | "dns_error"
  | "access_denied"
  | "offline_firewall"
  | "other_issue";

export type SoftwareCategoryFilter =
  | "all"
  | "windows"
  | "linux"
  | "mac"
  | "android"
  | "antivirus"
  | "os"
  | "sql";

export interface SoftwareCatalogItem {
  key: string;
  name: string;
  version: string;
  latest_version?: string;
  publisher: string;
  type: string;
  category: string;
  platform: string;
  total: number;
  host_ids: string[];
  host_names: string[];
}

export interface DashboardCustomField {
  id: string;
  label: string;
  value: string;
  hint?: string;
  color?: "emerald" | "sky" | "amber" | "rose" | "slate";
}

export interface DashboardCustomConfig {
  title: string;
  subtitle: string;
  showKpis: boolean;
  showCharts: boolean;
  showAlerts: boolean;
  showNotes: boolean;
  notesTitle: string;
  notesBody: string;
  availabilityGoalPct: number;
  cpuAlertPct: number;
  ramAlertPct: number;
  diskAlertPct: number;
  kpiLabels: {
    online: string;
    availability: string;
    cpu: string;
    ram: string;
    disk: string;
  };
  customFields: DashboardCustomField[];
}

export type ReportSource = "hosts" | "software" | "discovery";
export type ReportRuleOp = "contains" | "eq" | "neq" | "gt" | "lt";

export interface ReportFilterRule {
  id: string;
  field: string;
  op: ReportRuleOp;
  value: string;
}

export interface CustomReportTemplate {
  id: string;
  name: string;
  description?: string;
  source: ReportSource;
  columns: string[];
  rules: ReportFilterRule[];
  created_at?: number;
  updated_at?: number;
}

export interface DiscoveryState {
  scan_running: boolean;
  is_cloud?: boolean;
  default_subnet: string;
  local_ip: string;
  latest_scan?: {
    subnet: string;
    total_ips: number;
    alive_count: number;
    status: string;
    started_at: number;
    finished_at?: number;
  } | null;
  results: DiscoveryResult[];
}

export interface SoftwareItem {
  software_name: string;
  version?: string;
  latest_version?: string;
  update_available?: boolean;
  version_source?: string;
  winget_id?: string;
  vendor_url?: string;
  publisher?: string;
  classe?: string;
  classificacao?: string;
  data_instalacao?: string;
  primeiro_inventario?: string;
  data_utilizacao?: string;
  nivel_uso?: string;
  ultimo_processo?: string;
  licenciado: boolean;
  pkey?: string;
  pid?: string;
}

export interface OccurrenceItem {
  id: number;
  host_id: string;
  tipo: string;
  titulo: string;
  descricao?: string;
  autor: string;
  created_at: number;
}

export interface HistoryItem {
  id: number;
  campo: string;
  valor_anterior?: string;
  valor_novo?: string;
  autor: string;
  created_at: number;
}

export interface PerformanceData {
  host_id: string;
  days: number;
  samples: number;
  performance_label: string;
  performance_desc: string;
  avg_cpu_pct: number;
  avg_ram_pct: number;
  disk_health_pct: number;
  disk_free_pct: number;
  disk_free_gb: number;
  disk_total_gb: number;
  hourly: { label: string; cpu: number; ram: number }[];
  weekday: { label: string; cpu: number; ram: number }[];
}

export interface TaskItem {
  id: string;
  host_id: string;
  host_name?: string;
  title: string;
  shell: string;
  command: string;
  status: string;
  exit_code?: number | null;
  stdout?: string;
  stderr?: string;
  created_at: number;
}

export interface SettingsData {
  agent_token: string;
  server_url: string;
  local_ip: string;
  default_subnet: string;
  offline_threshold_seconds: number;
  tenant_id?: string;
  tenant_name?: string;
  is_tenant_token?: boolean;
}

export interface RemoteInstallResultItem {
  ip: string;
  status: "success" | "failed" | "manual_required" | "command_ready";
  message: string;
  output?: string;
}

export interface BillingPlan {
  id: string;
  name: string;
  description: string;
  price_cents: number;
  billing_cycle: "trial" | "monthly" | "yearly" | string;
  is_recommended?: boolean;
  limits: {
    max_assets: number;
    max_users: number;
    priority_support?: boolean;
  };
}

export interface BillingStatus {
  allowed: boolean;
  in_grace_period?: boolean;
  allow_simulation?: boolean;
  status: "trialing" | "active" | "past_due" | "canceled" | string;
  message: string;
  subscription?: {
    plan_id?: string;
    plan_name?: string;
    price_cents?: number;
    billing_cycle?: string;
    current_period_end?: number;
    grace_period_days?: number;
  };
  usage?: {
    assets_count?: number;
  };
  limits?: {
    max_assets?: number;
    max_users?: number;
  };
  enabled_addons?: string[];
  addons_monthly_cents?: number;
  total_monthly_cents?: number;
}

export interface BillingEvent {
  id?: number;
  created_at: number;
  gateway: string;
  event_type: string;
  status: string;
}

export interface AdminOverview {
  total_tenants: number;
  active_tenants: number;
  trial_tenants: number;
  past_due_tenants: number;
  canceled_tenants: number;
  total_hosts: number;
  total_users: number;
  mrr_cents: number;
  addons_mrr_cents?: number;
  total_active_addons?: number;
}

export interface TenantItem {
  id: string;
  name: string;
  slug: string;
  document?: string;
  email?: string;
  notes?: string;
  agent_token: string;
  is_active: boolean;
  created_at: number;
  hosts_count: number;
  users_count: number;
  plan_id: string;
  plan_name: string;
  price_cents: number;
  billing_cycle: string;
  subscription_status: string;
  current_period_end: number;
  days_remaining: number;
  max_assets: number;
  in_grace_period: boolean;
  db_mode?: string;
  db_schema?: string;
  db_url_masked?: string;
  db_status?: string;
  db_error?: string;
  db_provisioned_at?: number | null;
  license_token?: string;
  license_expires_at?: number | null;
  license_issued_at?: number | null;
  enabled_addons?: string[];
  addons_count?: number;
  addons_monthly_cents?: number;
}

export interface AddonCatalogItem {
  id: string;
  name: string;
  category: string;
  description: string;
  icon: string;
  price_cents: number;
  billing_type: string;
  sort_order: number;
  is_active: boolean;
}

export interface TenantAddonItem {
  id: string;
  name: string;
  category: string;
  description: string;
  icon: string;
  price_cents: number;
  billing_type: string;
  sort_order: number;
  enabled: boolean;
  custom_price_cents: number | null;
  effective_price_cents: number;
  monthly_cost_cents: number;
  enabled_at?: number | null;
  enabled_by?: string;
  updated_at?: number | null;
}

export interface TenantAddonsState {
  tenant_id: string;
  assets_count: number;
  items: TenantAddonItem[];
  enabled_ids: string[];
  addons_monthly_cents: number;
}

export interface TenantUser {
  id: string;
  username: string;
  tenant_id: string;
  role: string;
  email?: string;
  is_active: boolean;
  created_at: number;
  last_login_at?: number | null;
}
