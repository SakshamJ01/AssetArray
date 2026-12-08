export const DEFAULT_BACKEND_ENDPOINT = "https://assetarray.onrender.com";

const APPROVED_PRODUCTION_ORIGIN = new URL(DEFAULT_BACKEND_ENDPOINT).origin;

/**
 * Validate a backend destination before attaching credentials. Production
 * builds are pinned to the approved HTTPS API origin; custom endpoints are
 * available only in development builds.
 */
export function normalizeBackendEndpoint(endpoint: string, production = process.env.NODE_ENV === "production"): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint.trim());
  } catch {
    throw new Error("Backend URL must be a valid http or https address.");
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Backend URL cannot contain credentials, query parameters, or fragments.");
  }

  if (production) {
    if (parsed.protocol !== "https:" || parsed.origin !== APPROVED_PRODUCTION_ORIGIN || parsed.pathname !== "/") {
      throw new Error("Production builds can use only the approved AssetArray backend origin.");
    }
  } else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Backend URL must use http or https.");
  }

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}
