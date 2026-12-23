/**
 * A provider that is asked too much says for how long to stay away. Every request
 * to it has to know: one more meanwhile is turned away as well, and counts again.
 */
export function createCooldown() {
  let until = 0;
  return {
    begin(ms: number) {
      until = Math.max(until, Date.now() + ms);
    },
    left() {
      return Math.max(0, until - Date.now());
    },
  };
}

/** Lets `limit` calls through in any `windowMs`. */
export function createAllowance(limit: number, windowMs: number) {
  let taken: number[] = [];
  const recent = () => (taken = taken.filter((at) => at > Date.now() - windowMs));
  return {
    note() {
      recent().push(Date.now());
    },
    isUsedUp() {
      return recent().length >= limit;
    },
  };
}

export function createAbortError() {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

export async function waitWithAbort(ms: number, signal?: AbortSignal) {
  if (signal?.aborted) throw createAbortError();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
