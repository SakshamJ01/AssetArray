import { useEffect, useState } from "react";
import type { FiduciaryDocument } from "../types/wealth";
import { listVaultDocuments } from "../services/documentVault";
import { subscribeToShowSampleData, getCachedShowSampleDataSetting } from "../services/sampleDataSettings";

export function getInitialSampleDocuments(clientId: string): FiduciaryDocument[] {
  return [
    {
      id: `demo-${clientId}-kyc`, clientId, name: "Sample identity reference",
      category: "kyc", fileSizeFormatted: "", uploadedAt: new Date().toISOString(),
      mimeType: "", status: "pending_review",
    },
    {
      id: `demo-${clientId}-ips`, clientId, name: "Sample investment policy statement",
      category: "ips", fileSizeFormatted: "", uploadedAt: new Date().toISOString(),
      mimeType: "", status: "pending_review",
    },
  ];
}

export function useDocumentVault(scope: string, clientId?: string) {
  const [stored, setStored] = useState<FiduciaryDocument[]>([]);
  const [sampleDataEnabled, setSampleDataEnabled] = useState(getCachedShowSampleDataSetting);
  const [loading, setLoading] = useState(Boolean(clientId));
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => subscribeToShowSampleData(setSampleDataEnabled), []);
  useEffect(() => {
    if (!clientId) return;
    let active = true;
    setLoading(true);
    setError("");
    void listVaultDocuments(scope, clientId)
      .then(result => { if (active) setStored(result); })
      .catch(() => { if (active) setError("The saved vault could not be opened. The local copy is still available for recovery."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [scope, clientId, retry]);
  const showingSamples = Boolean(clientId && !error && !loading && !stored.length && sampleDataEnabled);

  return {
    documents: showingSamples && clientId ? getInitialSampleDocuments(clientId) : stored,
    showingSamples, loading, error, setStored, reload: () => setRetry(current => current + 1),
  };
}
