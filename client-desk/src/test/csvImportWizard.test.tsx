import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ImportsScreen } from "../features/imports/ImportsScreen";

describe("ImportsScreen (Staged CSV Import Wizard)", () => {
  it("stages CSV, previews duplicates/errors, allows resolution, and commits", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith("/imports")) {
        return new Response(
          JSON.stringify({
            job: {
              id: "job-1",
              firmId: "f1",
              fileName: "clients.csv",
              fileDigest: "sha",
              status: "STAGED",
              rowCount: 3,
              rows: [],
              initiatedBy: "u1",
              version: 1,
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.endsWith("/imports/job-1/preview")) {
        return new Response(
          JSON.stringify({
            job: {
              id: "job-1",
              firmId: "f1",
              fileName: "clients.csv",
              fileDigest: "sha",
              status: "PREVIEWED",
              rowCount: 3,
              summary: { validCount: 1, duplicateCount: 1, errorCount: 1 },
              rows: [
                {
                  rowId: "row_1",
                  rowNumber: 1,
                  raw: { displayName: "New Lead", phone: "9820011223" },
                  normalized: { displayName: "New Lead" },
                  suggestedAction: "CREATE",
                  errors: [],
                  duplicateCandidates: [],
                },
                {
                  rowId: "row_2",
                  rowNumber: 2,
                  raw: { displayName: "Meera Sharma", phone: "9820000001" },
                  normalized: { displayName: "Meera Sharma" },
                  suggestedAction: "SKIP",
                  errors: [],
                  duplicateCandidates: [{ id: "c-1", displayName: "Meera Sharma", reason: "PHONE_MATCH" }],
                },
                {
                  rowId: "row_3",
                  rowNumber: 3,
                  raw: { displayName: "", phone: "bad" },
                  suggestedAction: "ERROR",
                  errors: ["Missing displayName"],
                  duplicateCandidates: [],
                },
              ],
              initiatedBy: "u1",
              version: 2,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.endsWith("/imports/job-1/commit")) {
        return new Response(
          JSON.stringify({
            job: { id: "job-1", status: "COMMITTED", rowCount: 3, rows: [], version: 3 },
            createdCount: 1,
            updatedCount: 1,
            skippedCount: 0,
            errorCount: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected fetch ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onCompleted = vi.fn();
    const onNotify = vi.fn();

    render(<ImportsScreen onCompleted={onCompleted} onNotify={onNotify} />);

    await user.type(
      screen.getByLabelText(/Or paste CSV text/i),
      "displayName,phone\nNew Lead,9820011223\nMeera Sharma,9820000001\n,bad"
    );
    await user.click(screen.getByRole("button", { name: "Stage & Preview" }));

    expect(await screen.findByText(/Missing displayName/i)).toBeInTheDocument();
    expect(screen.getByText(/Matches: Meera Sharma/i)).toBeInTheDocument();

    // Change duplicate resolution from SKIP to UPDATE
    await user.selectOptions(screen.getByLabelText("Resolution for row 2"), "UPDATE");
    await user.click(screen.getByRole("button", { name: "Approve & Commit Import" }));

    await waitFor(() => {
      expect(screen.getByText("Import Completed")).toBeInTheDocument();
    });
    expect(onCompleted).toHaveBeenCalledTimes(1);

    const commitCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/commit")) as
      | [RequestInfo | URL, RequestInit?]
      | undefined;
    const commitBody = JSON.parse(String(commitCall?.[1]?.body));
    expect(commitBody.resolutions).toEqual({ row_1: "CREATE", row_2: "UPDATE" });
  });
});
