# SonarGrid — Inventário de Hosts e Descoberta de Rede (SaaS)

Plataforma inspirada no Zabbix, focada nesta **v2.0 (Inventário)** em escanear a rede e coletar informações completas de hardware, sistema operacional, rede, softwares instalados e serviços ativos de cada host — com **instalador nativo Windows `.msi`** (sem precisar de Python instalado nas máquinas).

> **Segurança (modo SaaS / Inventário):** nesta versão, a execução remota de comandos/scripts fica **desabilitada por padrão** tanto no servidor (`SONARGRID_ENABLE_REMOTE_TASKS=false`) quanto no agente (`allow_remote: false`). Para reativar no futuro, defina `SONARGRID_ENABLE_REMOTE_TASKS=true` no servidor.

## O que está incluído

- **Servidor Central (`server/`)**: API FastAPI + SQLite + Dashboard Web focado em inventário.
  - Endpoints do agente protegidos por `X-Agent-Token`:
    - `POST /api/agent/heartbeat` — recebe métricas e inventário completo (fabricante, modelo, serial/BIOS, domínio, usuário logado, partições, interfaces, softwares e serviços).
    - `POST /api/agent/discovery` — recebe dispositivos vizinhos escaneados pelo agente na rede local (LAN) do cliente (essencial em arquitetura SaaS).
  - `GET /download/SonarGridAgent.msi` — serve o `.msi` local ou redireciona para o Release mais recente no GitHub.
  - `GET /api/config` — informa o modo ativo (`inventory` ou `full`).
- **Agente Multiplataforma (`agent/agent.py` v2.0.0)**:
  - Lê `config.json` (gravado automaticamente pelo `.msi` em `C:\ProgramData\SonarGridAgent\config.json`).
  - Coleta inventário detalhado a cada 10 minutos e heartbeats leves a cada 30 segundos.
  - Suporta scanner LAN opcional (`--scan-local` / `"scan_local": true`) para descobrir máquinas sem agente na rede local do cliente.
- **Instalador Windows `.msi` (`installer/windows/`) + GitHub Actions**:
  - [`.github/workflows/build-msi.yml`](.github/workflows/build-msi.yml) compila `sonargrid-agent.exe` (PyInstaller, zero dependência de Python) e empacota **`SonarGridAgent.msi`** (WiX Toolset v3) automaticamente em um runner `windows-latest`.
  - Push de tag `v*` (ex: `git tag v2.0.0 && git push origin v2.0.0`) anexa o `.msi` automaticamente ao **GitHub Release**.

## Instalação Silenciosa no Windows (`.msi`)

Sem precisar de Python na máquina do cliente (GPO, Intune ou Prompt Admin):

```cmd
msiexec /i SonarGridAgent.msi /qn SERVER_URL="https://seu-saas.exemplo.com" AGENT_TOKEN="SEU_TOKEN" GROUP_NAME="Matriz" SCAN_LOCAL="true"
```

## Como iniciar o Servidor Central localmente

```bash
cd SonarGrid
chmod +x run_server.sh
./run_server.sh
```

Acesse `http://IP_DO_SERVIDOR:8000`.
