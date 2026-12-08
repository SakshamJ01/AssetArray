const productionApiOrigin = "https://assetarray.onrender.com";
const productionWebOrigins = Object.freeze(["https://asset-array.web.app", "https://asset-array.firebaseapp.com"]);

function exactOrigin(value) {
  try {
    const url = new URL(value);
    if (url.origin === "null" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

function readStagingGateway(web, api) {
  if (web === undefined && api === undefined) return null;
  const frontend = exactOrigin(web);
  const backend = exactOrigin(api);
  const production = [productionApiOrigin, ...productionWebOrigins];
  if (frontend?.protocol !== "https:" || backend?.protocol !== "https:" ||
      production.includes(frontend.origin) || production.includes(backend.origin)) {
    throw new Error("A staging build requires its own explicit HTTPS web and API origins.");
  }
  return Object.freeze({ webOrigin: frontend.origin, apiOrigin: backend.origin });
}

function googleOrigins(value) {
  if (value === undefined) return productionWebOrigins;
  return value.split(",").flatMap(entry => {
    const url = exactOrigin(entry.trim());
    return url && (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost")) ? [url.origin] : [];
  });
}

module.exports = { productionApiOrigin, productionWebOrigins, readStagingGateway, googleOrigins };
