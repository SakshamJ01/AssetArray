import { refreshAdvisorToken } from "../src/services/secureSync";

const options = { endpoint: "https://assetarray.example", refreshToken: "test-refresh" };
const session = { ok: true, accessToken: "next-access", refreshToken: "next-refresh", expiresIn: 900 };

afterEach(() => jest.restoreAllMocks());

test("concurrent callers share a refresh and a lost response retries with the same request ID", async () => {
  const fetchMock = jest.spyOn(global, "fetch")
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ ok: true, json: async () => session } as Response);

  const first = refreshAdvisorToken(options);
  const concurrent = refreshAdvisorToken(options);
  expect(concurrent).toBe(first);
  await expect(first).resolves.toEqual(session);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const [original, retry] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(original.refreshToken).toBe(options.refreshToken);
  expect(original.requestId).toMatch(/^[a-f\d]{32}$/);
  expect(retry).toEqual(original);
});

test("the client stops retrying after refresh credentials are rejected", async () => {
  const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({ ok: false, status: 401 } as Response);
  await expect(refreshAdvisorToken(options)).rejects.toThrow("Please sign in again.");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
