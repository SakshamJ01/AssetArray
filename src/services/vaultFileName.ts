export function vaultExportFileName(title: string) {
  const base = title.trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\.pdf$/i, "")
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 64);
  return (base || "document") + ".pdf";
}
