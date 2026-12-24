export async function api<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errObj = data as { detail?: string } | null;
    throw new Error(errObj?.detail || `Erro HTTP ${res.status}`);
  }
  return data as T;
}
