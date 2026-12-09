import { useEffect, useState } from "react";
import type { FiduciaryDocument } from "../types/wealth";
import { listVaultDocuments } from "../services/documentVault";
export function useDocumentVault(scope: string, clientId?: string) {
  const [stored, setStored] = useState<FiduciaryDocument[]>([]);
  const [loading, setLoading] = useState(Boolean(clientId));
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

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

  return {
    documents: stored,
    loading, error, setStored, reload: () => setRetry(current => current + 1),
  };
}
