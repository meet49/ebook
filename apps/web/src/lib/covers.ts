import "server-only";

const API_URL = process.env.API_URL ?? "http://127.0.0.1:5000";

const MONTH = 60 * 60 * 24 * 30;

/**
 * Loads a public book cover (`/api/v1/products/<slug>/cover?v=<version>`) and keeps it in the
 * website's own cache. A new upload gets a new version, so a month is safe. The cached copy
 * survives deploys and is still served while the API is down, and the API sends each cover only
 * about once a month instead of once per CDN region per day.
 */
export function fetchCover(path: string, timeoutMs: number): Promise<Response> {
  return fetch(`${API_URL}${path}`, { next: { revalidate: MONTH }, signal: AbortSignal.timeout(timeoutMs) });
}
