# SonarGrid — Monitoramento e Automação de Rede Local

Subsistema inspirado no Zabbix, projetado para redes locais e laboratórios de alunos (Linux e Windows).

## O que está incluído

- **Servidor Central (`server/`)**: API FastAPI + banco SQLite + Dashboard Web moderno em tempo real (sem dependências externas de CDN).
- **Descoberta de Rede (`server/discovery.py`)**: varredura paralela da sub-rede local via ICMP ping, tabela ARP (MAC), DNS reverso e portas TCP comuns (`22, 80, 135, 139, 443, 445, 3389, 5900, 8000, 8080, 10050`).
- **Agente do Aluno (`agent/agent.py`)**: agente leve multiplataforma (funciona com `psutil` ou apenas biblioteca padrão Python) que:
  - Coleta CPU, RAM, Disco, Rede (TX/RX), SO, arquitetura, IP, MAC e uptime;
  - Envia heartbeats periódicos para o servidor central;
  - Busca e executa tarefas remotas (Bash/Sh no Linux, PowerShell/CMD no Windows) e devolve `stdout`, `stderr` e `exit_code`.
- **Instaladores Automáticos**:
  - Linux (`systemd`): `agent/install_linux.sh`
  - Windows (Tarefa Agendada na inicialização): `agent/install_windows.ps1`

## Como iniciar o Servidor Central

```bash
cd sonargrid
chmod +x run_server.sh
./run_server.sh
```

Ou manualmente:

```bash
cd sonargrid/server
pip install -r requirements.txt
python3 -m uvicorn main:app --host 0.0.0.0 --port 8000
```

Acesse o dashboard em `http://IP_DO_SERVIDOR:8000`.

## Como instalar o Agente nas máquinas dos alunos

No dashboard, abra a aba **Agente (Alunos)** — os comandos já são gerados automaticamente com o IP do servidor e o token de autenticação atual.

### Linux (systemd)

```bash
curl -sSL http://IP_DO_SERVIDOR:8000/download/install_linux.sh | sudo bash -s -- "http://IP_DO_SERVIDOR:8000" "SEU_TOKEN" "Laboratório-01"
```

### Windows (PowerShell como Administrador)

```powershell
irm "http://IP_DO_SERVIDOR:8000/download/install_windows.ps1" -OutFile install_windows.ps1
.\install_windows.ps1 -ServerUrl "http://IP_DO_SERVIDOR:8000" -Token "SEU_TOKEN" -Group "Laboratório-01"
```

### Execução manual para testes

```bash
python3 agent/agent.py --server http://127.0.0.1:8000 --token SEU_TOKEN --interval 5 --group Teste
```

Use `--once` para enviar apenas um ciclo e sair.

## Segurança e Boas Práticas

- Todos os endpoints do agente (`/api/agent/*`) exigem o header `X-Agent-Token`.
- Você pode rotacionar o token a qualquer momento pela aba **Agente (Alunos)**.
- Como o agente executa comandos enviados pelo dashboard, mantenha o servidor restrito à rede interna/VLAN de gerenciamento do laboratório e, em produção, coloque um proxy reverso com HTTPS e autenticação de administrador.
