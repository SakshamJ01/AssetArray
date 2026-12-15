import React, { useState } from "react";
import { commitCsvImport, previewCsvImport, stageCsvImport } from "../../api/endpoints";
import type { CrmImportJob } from "../../api/types";
import { Badge, ErrorBanner } from "../../components/ui";

export function ImportsScreen({
  onCompleted,
  onNotify,
}: {
  onCompleted: () => void;
  onNotify: (msg: string) => void;
}) {
  const [step, setStep] = useState<"UPLOAD" | "PREVIEW" | "DONE">("UPLOAD");
  const [fileName, setFileName] = useState("clients.csv");
  const [csvText, setCsvText] = useState("");
  const [job, setJob] = useState<CrmImportJob | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, "CREATE" | "SKIP" | "UPDATE">>({});
  const [commitResult, setCommitResult] = useState<{
    createdCount: number;
    skippedCount: number;
    updatedCount: number;
    errorCount: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const text = await file.text();
    setCsvText(text);
  }

  async function handleStageAndPreview(e: React.FormEvent) {
    e.preventDefault();
    if (!csvText.trim()) {
      setError("Paste CSV rows or select a .csv file first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const staged = await stageCsvImport(csvText, fileName);
      const previewed = await previewCsvImport(staged.job.id);
      setJob(previewed.job);
      const initialResolutions: Record<string, "CREATE" | "SKIP" | "UPDATE"> = {};
      for (const row of previewed.job.rows) {
        const key = row.rowId || String(row.rowIndex ?? row.rowNumber ?? 0);
        const derivedStatus =
          row.status ||
          (row.errors.length > 0
            ? "ERROR"
            : row.duplicateCandidates && row.duplicateCandidates.length > 0
            ? "DUPLICATE"
            : "VALID");
        if (derivedStatus === "DUPLICATE") {
          initialResolutions[key] = row.resolution || "SKIP";
        } else if (derivedStatus === "VALID") {
          initialResolutions[key] = row.resolution || "CREATE";
        }
      }
      setResolutions(initialResolutions);
      setStep("PREVIEW");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to parse CSV import.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCommit() {
    if (!job) return;
    setBusy(true);
    setError(null);
    try {
      const res = await commitCsvImport(job.id, resolutions);
      setJob(res.job);
      setCommitResult({
        createdCount: res.createdCount,
        skippedCount: res.skippedCount,
        updatedCount: res.updatedCount,
        errorCount: res.errorCount,
      });
      setStep("DONE");
      onNotify(
        `CSV import complete: ${res.createdCount} created, ${res.updatedCount} updated, ${res.skippedCount} skipped.`
      );
      onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to commit import.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">CSV Import Wizard</h1>
          <p className="page-subtitle">
            Stage, inspect duplicates and validation errors, then approve commit
          </p>
        </div>
      </div>

      {error && <ErrorBanner message={error} />}

      {step === "UPLOAD" && (
        <form className="card stack-md" onSubmit={handleStageAndPreview}>
          <label className="field">
            <span className="field-label">Upload .csv file</span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="input"
              onChange={(e) => void handleFileSelect(e)}
            />
          </label>
          <label className="field">
            <span className="field-label">Or paste CSV text</span>
            <textarea
              className="textarea"
              style={{ minHeight: 160, fontFamily: "monospace", fontSize: 13 }}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={"displayName,phone,email,city,lifecycleStatus,priority\nMeera Sharma,+919820011223,meera@example.com,Mumbai,LEAD,HIGH"}
            />
          </label>
          <div className="row-between">
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
              No records are created until you review duplicates &amp; click Commit.
            </span>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "Analyzing..." : "Stage & Preview"}
            </button>
          </div>
        </form>
      )}

      {step === "PREVIEW" && job && (
        <div className="card stack-md">
          <div className="row-between">
            <div>
              <strong>Preview: {job.fileName || "Uploaded CSV"}</strong>
              <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                {job.rowCount} row(s) · Valid: {job.summary?.validCount ?? 0} · Duplicates:{" "}
                {job.summary?.duplicateCount ?? 0} · Errors: {job.summary?.errorCount ?? 0}
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setStep("UPLOAD")}>
              Back
            </button>
          </div>

          <div className="table-wrap">
            <table className="desk-table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Name / Contact</th>
                  <th>Status</th>
                  <th>Details</th>
                  <th>Resolution</th>
                </tr>
              </thead>
              <tbody>
                {job.rows.map((row, idx) => {
                  const rowKey = row.rowId || String(row.rowIndex ?? row.rowNumber ?? idx);
                  const rowNum = row.rowNumber ?? (row.rowIndex !== undefined ? row.rowIndex + 1 : idx + 1);
                  const rowStatus =
                    row.status ||
                    (row.errors.length > 0
                      ? "ERROR"
                      : row.duplicateCandidates && row.duplicateCandidates.length > 0
                      ? "DUPLICATE"
                      : "VALID");
                  return (
                  <tr key={rowKey}>
                    <td className="tabular-nums">{rowNum}</td>
                    <td>
                      <strong>{row.normalized?.displayName || row.raw.displayName || "—"}</strong>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {row.raw.phone || "—"} · {row.raw.email || "—"}
                      </div>
                    </td>
                    <td>
                      <Badge
                        tone={
                          rowStatus === "VALID"
                            ? "success"
                            : rowStatus === "DUPLICATE"
                            ? "warn"
                            : "danger"
                        }
                      >
                        {rowStatus}
                      </Badge>
                    </td>
                    <td>
                      {row.errors.length > 0 && (
                        <div style={{ color: "var(--danger-text)", fontSize: 13 }}>
                          {row.errors.join("; ")}
                        </div>
                      )}
                      {row.duplicateCandidates && row.duplicateCandidates.length > 0 && (
                        <div style={{ fontSize: 13 }}>
                          Matches:{" "}
                          {row.duplicateCandidates.map((d) => d.displayName).join(", ")}
                        </div>
                      )}
                    </td>
                    <td>
                      {rowStatus === "ERROR" ? (
                        <span style={{ fontSize: 13, color: "var(--text-muted)" }}>Cannot import</span>
                      ) : (
                        <select
                          className="select"
                          aria-label={`Resolution for row ${rowNum}`}
                          value={resolutions[rowKey] || "SKIP"}
                          onChange={(e) =>
                            setResolutions((prev) => ({
                              ...prev,
                              [rowKey]: e.target.value as
                                | "CREATE"
                                | "SKIP"
                                | "UPDATE",
                            }))
                          }
                        >
                          <option value="CREATE">Create new</option>
                          <option value="UPDATE">Update match</option>
                          <option value="SKIP">Skip row</option>
                        </select>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="row-between">
            <button type="button" className="btn" onClick={() => setStep("UPLOAD")} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void handleCommit()} disabled={busy}>
              {busy ? "Committing..." : "Approve & Commit Import"}
            </button>
          </div>
        </div>
      )}

      {step === "DONE" && commitResult && (
        <section className="card stack-md" aria-label="Import summary">
          <h2 style={{ margin: 0, fontSize: 18 }}>Import Completed</h2>
          <div className="grid-metrics">
            <div className="metric-card">
              <span className="metric-label">Created</span>
              <span className="metric-value tabular-nums">{commitResult.createdCount}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Updated</span>
              <span className="metric-value tabular-nums">{commitResult.updatedCount}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Skipped</span>
              <span className="metric-value tabular-nums">{commitResult.skippedCount}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Errors</span>
              <span className="metric-value tabular-nums">{commitResult.errorCount}</span>
            </div>
          </div>
          <div className="row-wrap">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setCsvText("");
                setJob(null);
                setCommitResult(null);
                setStep("UPLOAD");
              }}
            >
              Start Another Import
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
