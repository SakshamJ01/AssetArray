import { productionApiOrigin, readStagingGateway } from "./publicWebOrigins";

const stagingGateway = readStagingGateway(
  process.env.EXPO_PUBLIC_ASSETARRAY_STAGING_WEB,
  process.env.EXPO_PUBLIC_ASSETARRAY_STAGING_API,
);
export const DEFAULT_BACKEND_ENDPOINT = stagingGateway?.apiOrigin ?? productionApiOrigin;

/**
 * Validate a backend destination before attaching credentials. Production
 * builds are pinned to their production or build-time staging gateway.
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

  if (stagingGateway) {
    if (typeof window === "undefined" || window.location?.origin !== stagingGateway.webOrigin ||
        parsed.origin !== stagingGateway.apiOrigin || parsed.pathname !== "/") {
      throw new Error("This staging build can connect only from its configured web origin to its staging backend.");
    }
  } else if (production) {
    if (parsed.protocol !== "https:" || parsed.origin !== productionApiOrigin || parsed.pathname !== "/") {
      throw new Error("Production builds can use only the approved AssetArray backend origin.");
    }
  } else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Backend URL must use http or https.");
  }

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}
