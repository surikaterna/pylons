type Pin<T> = { id: T; bytes: number; sha256: string };
export type Checked<T> = { blob: Blob; integrity: string; id: T };

export async function readScript<T>(path: string, pin: Pin<T>, signal: AbortSignal): Promise<Checked<T>> {
  const url = new URL(path, location.origin).href;
  const response = await fetch(url, { signal, redirect: "error", mode: "same-origin", credentials: "omit", cache: "no-store" });
  if (response.status !== 200 || response.redirected || response.url !== url || !response.body) {
    await response.body?.cancel();
    throw Error("response");
  }
  const reader = response.body.getReader();
  const data = new Uint8Array(pin.bytes);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > data.length) throw Error("overflow");
      data.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== data.length) throw Error("short");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  if (hash.toHex() !== pin.sha256) throw Error("integrity");
  return { id: pin.id, blob: new Blob([data], { type: "text/javascript" }), integrity: `sha256-${btoa(String.fromCharCode(...hash))}` };
}

export async function insert<T>({ blob, integrity, id }: Checked<T>, signal: AbortSignal, trace: { scripts: T[]; revoked: number }) {
  signal.throwIfAborted();
  const script = document.createElement("script");
  script.integrity = integrity;
  script.src = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = () => reject(Error("script"));
      trace.scripts.push(id);
      document.head.append(script);
    });
  } finally {
    script.remove();
    URL.revokeObjectURL(script.src);
    trace.revoked++;
  }
}
