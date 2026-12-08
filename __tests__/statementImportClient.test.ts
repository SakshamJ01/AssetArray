import { createStatementImportClient } from "../src/services/secureSync";
import { mapStatementCsv } from "../src/services/statementImport";

const options = { currency: "INR", fallbackAssetClass: "Stocks" as const, assumePortfolioCurrency: true };
const source = 'Symbol,Instrument,Quantity,Avg Price,LTP,Current Value,PAN\nACME,"Acme, Ltd",0,"1,000.25",55,0,ABCDE1234F';

test("mapped CSV sends only supported fields and does not invent values for zero", () => {
  expect(mapStatementCsv(source, options)).toEqual([{
    ticker: "ACME", assetName: "Acme, Ltd", quantity: "0", currentValue: "0", investedValue: "0.00",
    currency: "INR", assetClass: "Stocks",
  }]);
  expect(() => mapStatementCsv(source, { ...options, assumePortfolioCurrency: false })).toThrow(/Confirm the statement currency/);
});

test("the mapper derives exact decimal values and rejects missing or malformed rows", () => {
  expect(mapStatementCsv("Symbol\tInstrument\tQuantity\tAvg Price\tLTP\nACME\tAcme\t0.3\t0.1\t0.2", options)[0])
    .toMatchObject({ quantity: "0.3", currentValue: "0.06", investedValue: "0.03" });
  expect(() => mapStatementCsv(source + "\nACME,wrong-width", options)).toThrow(/different number/);
  expect(() => mapStatementCsv(source + '\nACME,"unclosed', options)).toThrow(/closing quote/);
  expect(() => mapStatementCsv("Symbol,Instrument,Quantity,Current Value\nACME,Acme,1,20", options))
    .toThrow(/both current and invested values/);
});

test("the import client scopes requests and reuses the supplied idempotency key", async () => {
  const mock = jest.spyOn(global, "fetch").mockImplementation(async () => new Response(JSON.stringify({
    portfolios: [], jobId: "fixture-preview", status: "PENDING_REVIEW",
  })));
  try {
    const client = createStatementImportClient({ endpoint: "https://assetarray.onrender.com", accessToken: "synthetic" });
    await client.targets("firm-client?other");
    await client.createPreview("fixture-preview", {
      id: "target", clientId: "client", clientName: "Client", currency: "INR", version: 2,
    }, mapStatementCsv(source, options));
    expect(mock.mock.calls[0][0]).toBe("https://assetarray.onrender.com/api/v4/ingestion/targets?clientId=firm-client%3Fother");
    const optionsSent = mock.mock.calls[1][1];
    const headers = new Headers(optionsSent?.headers);
    expect(headers.get("Authorization")).toBe("Bearer synthetic");
    expect(headers.get("Idempotency-Key")).toBe("fixture-preview");
    expect(JSON.parse(String(optionsSent?.body))).toMatchObject({ portfolioId: "target", expectedVersion: 2 });
    expect(String(optionsSent?.body)).not.toContain("ABCDE1234F");
    await client.resolveConflict("fixture-preview:ACME", "Checked the statement against the stored position", "USE_STATEMENT_VALUES");
    expect(mock.mock.calls[2][0]).toBe("https://assetarray.onrender.com/api/v4/reconciliation/fixture-preview%3AACME/resolve");
    expect(JSON.parse(String(mock.mock.calls[2][1]?.body))).toEqual({
      resolution: "USE_STATEMENT_VALUES", note: "Checked the statement against the stored position",
    });
  } finally {
    mock.mockRestore();
  }
});
