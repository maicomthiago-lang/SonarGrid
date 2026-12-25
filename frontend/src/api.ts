export class ApiError extends Error {
  status: number;
  code?: string;
  setupRequired?: boolean;

  constructor(message: string, status: number, code?: string, setupRequired?: boolean) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.setupRequired = setupRequired;
  }
}

export async function api<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errObj = data as { detail?: string; code?: string; setup_required?: boolean } | null;
    if (res.status === 401 && errObj?.code === "AUTH_REQUIRED") {
      window.dispatchEvent(
        new CustomEvent("sg:auth-required", { detail: { setupRequired: Boolean(errObj?.setup_required) } })
      );
    }
    throw new ApiError(
      errObj?.detail || `Erro HTTP ${res.status}`,
      res.status,
      errObj?.code,
      errObj?.setup_required
    );
  }
  return data as T;
}
