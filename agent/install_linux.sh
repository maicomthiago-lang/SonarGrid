#!/usr/bin/env bash
set -euo pipefail

# Instalador do SonarGrid Agent para Linux (systemd)
# Uso: curl -sSL http://IP_DO_SERVIDOR:8000/download/install_linux.sh | sudo bash -s -- http://IP_DO_SERVIDOR:8000 SEU_TOKEN [GRUPO]

SERVER_URL="${1:-}"
AGENT_TOKEN="${2:-}"
GROUP_NAME="${3:-Laboratório}"
INSTALL_DIR="/opt/sonargrid-agent"
SERVICE_NAME="sonargrid-agent"

if [[ -z "$SERVER_URL" || -z "$AGENT_TOKEN" ]]; then
  echo "Uso: sudo bash install_linux.sh <SERVER_URL> <AGENT_TOKEN> [GRUPO]"
  echo "Ex.: sudo bash install_linux.sh http://192.168.1.10:8000 lw_xxx Laboratório-A"
  exit 1
fi

SERVER_URL="${SERVER_URL%/}"

echo "[1/4] Verificando Python 3..."
if ! command -v python3 >/dev/null 2>&1; then
  echo "Instalando python3..."
  apt-get update && apt-get install -y python3
fi

echo "[2/4] Baixando agente em ${INSTALL_DIR}..."
mkdir -p "${INSTALL_DIR}"
curl -fsSL "${SERVER_URL}/download/agent.py" -o "${INSTALL_DIR}/agent.py"
chmod +x "${INSTALL_DIR}/agent.py"

# Tenta instalar psutil (opcional; o agente tem fallback nativo)
if command -v pip3 >/dev/null 2>&1; then
  pip3 install --quiet psutil 2>/dev/null || true
fi

echo "[3/4] Configurando serviço systemd (${SERVICE_NAME})..."
cat >/etc/systemd/system/${SERVICE_NAME}.service <<EOF
[Unit]
Description=SonarGrid Student Monitoring Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 ${INSTALL_DIR}/agent.py --server ${SERVER_URL} --token ${AGENT_TOKEN} --group "${GROUP_NAME}" --interval 10
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF

echo "[4/4] Iniciando serviço..."
systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"

echo "SonarGrid Agent instalado e em execução! Status:"
systemctl --no-pager status "${SERVICE_NAME}" | head -n 12
