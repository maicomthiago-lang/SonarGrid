import { useState } from "react";
import { KeyRound, Lock, ShieldCheck, X } from "lucide-react";
import { api } from "../api";
import sonargridIcon from "../assets/sonargrid-icon.svg";

export interface AuthStatus {
  authenticated: boolean;
  has_session?: boolean;
  enforced: boolean;
  setup_required: boolean;
  username: string;
  role?: string;
  is_superadmin?: boolean;
  tenant_id?: string;
  tenant_name?: string;
  auth_disabled: boolean;
}

export function LoginScreen({
  setupRequired,
  defaultUsername,
  onAuthenticated,
}: {
  setupRequired: boolean;
  defaultUsername?: string;
  onAuthenticated: () => void;
}) {
  const [username, setUsername] = useState(defaultUsername || "admin");
  const [password, setPassword] = useState("");
  const [agentToken, setAgentToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (setupRequired) {
        await api("/api/auth/setup", {
          method: "POST",
          body: JSON.stringify({ username, password, agent_token: agentToken }),
        });
      } else {
        await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ username, password }),
        });
      }
      onAuthenticated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-sg-bg p-4 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-sg-surface p-6 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <img src={sonargridIcon} alt="SonarGrid" className="h-11 w-11 rounded-xl" />
          <div>
            <div className="text-lg font-bold text-white">
              Sonar<span className="text-emerald-500">Grid</span>
            </div>
            <div className="text-xs text-slate-400">
              {setupRequired ? "Configuração inicial de segurança" : "Acesso restrito ao console"}
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Usuário</label>
            <input
              type="text"
              className="sg-input w-full"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              {setupRequired ? "Nova senha (mín. 8 caracteres)" : "Senha"}
            </label>
            <input
              type="password"
              className="sg-input w-full"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={setupRequired ? "new-password" : "current-password"}
              minLength={setupRequired ? 8 : 1}
              required
            />
          </div>
          {setupRequired && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Token do Agente (validação do proprietário)
              </label>
              <input
                type="password"
                className="sg-input w-full font-mono text-xs"
                placeholder="sg_..."
                value={agentToken}
                onChange={(e) => setAgentToken(e.target.value)}
                required
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button type="submit" disabled={loading} className="sg-btn-primary w-full justify-center py-2.5">
            <Lock size={15} />
            {loading ? "Validando..." : setupRequired ? "Ativar Senha e Entrar" : "Entrar no Console"}
          </button>
        </form>
      </div>
    </div>
  );
}

export function PasswordSetupModal({
  mode,
  prefilledAgentToken,
  defaultUsername,
  onClose,
  onSuccess,
}: {
  mode: "setup" | "change";
  prefilledAgentToken?: string;
  defaultUsername?: string;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const [username, setUsername] = useState(defaultUsername || "admin");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [agentToken, setAgentToken] = useState(prefilledAgentToken || "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError("A senha deve ter pelo menos 8 caracteres.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("A confirmação de senha não confere.");
      return;
    }
    setLoading(true);
    try {
      if (mode === "setup") {
        await api("/api/auth/setup", {
          method: "POST",
          body: JSON.stringify({
            username,
            password: newPassword,
            agent_token: agentToken,
          }),
        });
        onSuccess("Proteção por senha ativada no console!");
      } else {
        await api("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify({
            current_password: currentPassword,
            new_password: newPassword,
          }),
        });
        onSuccess("Senha atualizada com sucesso!");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-sg-surface p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-base font-semibold text-white">
            {mode === "setup" ? (
              <>
                <ShieldCheck size={18} className="text-emerald-400" /> Proteger Console com Senha
              </>
            ) : (
              <>
                <KeyRound size={18} className="text-sky-400" /> Alterar Senha do Administrador
              </>
            )}
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:text-white">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === "setup" ? (
            <div>
              <label className="mb-1 block text-xs text-slate-300">Usuário administrador</label>
              <input
                type="text"
                className="sg-input w-full"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-xs text-slate-300">Senha atual</label>
              <input
                type="password"
                className="sg-input w-full"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-slate-300">Nova senha (mín. 8 caracteres)</label>
            <input
              type="password"
              className="sg-input w-full"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={8}
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Confirmar nova senha</label>
            <input
              type="password"
              className="sg-input w-full"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
            />
          </div>

          {mode === "setup" && !prefilledAgentToken && (
            <div>
              <label className="mb-1 block text-xs text-slate-300">Token do Agente</label>
              <input
                type="password"
                className="sg-input w-full font-mono text-xs"
                value={agentToken}
                onChange={(e) => setAgentToken(e.target.value)}
                required
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="sg-btn">
              Cancelar
            </button>
            <button type="submit" disabled={loading} className="sg-btn-primary">
              {loading ? "Salvando..." : mode === "setup" ? "Ativar Senha" : "Salvar Nova Senha"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
