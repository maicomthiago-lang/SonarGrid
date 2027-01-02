# SonarGrid — Gestão de Ativos, Inventário e Descoberta de Rede (SaaS v3.4.24)

Plataforma SaaS multi-tenant para inventário de endpoints, descoberta de rede, monitoramento de softwares/atualizações, helpdesk integrado e acesso remoto — com agentes para **Windows** (`.msi` nativo), **Linux** e **Android** (`.apk`), e frontend React/TypeScript.

> **Segurança:** execução remota de comandos/scripts fica **desabilitada por padrão** no servidor (`SONARGRID_ENABLE_REMOTE_TASKS=false`). O console usa sessões `HttpOnly` assinadas em HS512, PBKDF2-SHA256 (200k iterações), headers CSP/HSTS, rate limiting sliding window (Upstash Redis com fallback em memória). O módulo `server/quantum_crypto.py` (AES-256-GCM / ML-DSA-65) ainda não está integrado ao servidor.

## Arquitetura

- **Servidor Central (`server/`)**: API FastAPI ([`server/main.py`](server/main.py)) com suporte a **SQLite** (local) e **PostgreSQL** multi-tenant (`DATABASE_URL`).
  - **Multi-tenancy e licenças**: [`server/tenant_db.py`](server/tenant_db.py) (schema/DB dedicado por tenant e tokens `SG-LIC-...`).
  - **Billing**: [`server/billing.py`](server/billing.py) (planos, período de carência e webhooks Asaas/Stripe).
  - **Add-ons**: [`server/addons.py`](server/addons.py) (helpdesk bidirecional com alertas no tray, acesso remoto RustDesk/AnyDesk e módulos extras).
  - **Descoberta & versões**: [`server/discovery.py`](server/discovery.py) e [`server/vendor_versions.py`](server/vendor_versions.py).
  - **Segurança**: [`server/auth.py`](server/auth.py), [`server/ratelimit.py`](server/ratelimit.py) e [`server/quantum_crypto.py`](server/quantum_crypto.py).
- **Frontend (`frontend/`)**: SPA em React 18, TypeScript, Vite e Tailwind CSS. O build estático é servido a partir de `frontend/dist/`.
- **Agentes**:
  - **Windows/Linux (`agent/agent.py`)**: coleta de inventário, heartbeats, descoberta LAN opcional (`--scan-local`) e auto-update OTA.
  - **Android (`agent-android/`)**: agente nativo em Kotlin com enrolment via `/android-enroll`.
  - **Instalador Windows (`installer/windows/`)**: gera `SonarGridAgent.msi` (WiX Toolset) e inclui tray app PowerShell para abertura/resposta de chamados.
- **Deploy Serverless (`vercel.json` / `api/index.py`)**: entrypoint compatível com Vercel.
- **CI / Builds (`.github/workflows/`)**:
  - `build-msi.yml`: compila `sonargrid-agent.exe` e empacota `SonarGridAgent.msi`.
  - `build-android-apk.yml`: compila o APK Android.

## Configuração (Variáveis de Ambiente)

Copie `.env.example` para `.env` e configure as variáveis necessárias:

- **Banco**: `DATABASE_URL` (PostgreSQL em produção; vazio usa SQLite local).
- **Autenticação**: `SONARGRID_ADMIN_USER`, `SONARGRID_ADMIN_PASSWORD`, `SONARGRID_SECRET_KEY`, `SONARGRID_TRUST_PROXY_HEADERS`.
- **Rate Limiting**: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_AUTH_WINDOW`, `RATE_LIMIT_API_MAX`, `RATE_LIMIT_API_WINDOW`.
- **Criptografia**: `QUANTUM_MASTER_AES256_KEY`, `PQC_SIGNING_PUBLIC_KEY`, `PQC_SIGNING_SECRET_KEY` (geradas com `node scripts/generate-pqc-keys.mjs`).
- **Billing / Webhooks**: `ASAAS_WEBHOOK_TOKEN`, `STRIPE_WEBHOOK_SECRET`, `SONARGRID_ALLOW_BILLING_SIMULATION`.

## Instalação Silenciosa do Agente Windows (`.msi`)

```cmd
msiexec /i SonarGridAgent.msi /qn SERVER_URL="https://seu-saas.exemplo.com" AGENT_TOKEN="SEU_TOKEN" GROUP_NAME="Matriz" SCAN_LOCAL="true"
```

## Como iniciar localmente

```bash
chmod +x run_server.sh
./run_server.sh
```

Acesse `http://IP_DO_SERVIDOR:8000`.

Para rodar a suíte de testes:

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt pytest httpx
.venv/bin/pytest -v
```
