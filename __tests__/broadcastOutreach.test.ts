import { buildOutreachDraft, recipientContact, type OutreachClient } from "../src/services/broadcastOutreach";
import { createBroadcastClient } from "../src/services/secureSync";

const first: OutreachClient = {
  id: "first", name: "Amina $&", preferredChannel: "Email", email: "amina+desk@example.invalid", phone: "+91 98765 43210",
};
const second: OutreachClient = {
  id: "second", name: "Rahul", preferredChannel: "WhatsApp", email: "rahul@example.invalid", phone: "+91 98765 43211",
};

test("preferred outreach builds separate channel links and personalizes each independently", () => {
  const email = buildOutreachDraft(first, "Preferred", "Hello {ClientName}");
  expect(email).toMatchObject({ ready: true, channel: "Email", clientId: "first" });
  expect(decodeURIComponent(email.url)).toBe("mailto:amina+desk@example.invalid?subject=AssetArray advisory message&body=Hello Amina $&");
  const whatsapp = buildOutreachDraft(second, "Preferred", "Hello {ClientName}");
  expect(decodeURIComponent(whatsapp.url)).toBe("whatsapp://send?phone=919876543211&text=Hello Rahul");
  expect(buildOutreachDraft(second, "SMS", "Hello Rahul").url).toBe("sms:+919876543211?body=Hello%20Rahul");
});

test("invalid and multi-recipient addresses, unknown placeholders and implicit country codes are rejected", () => {
  expect(recipientContact({ ...first, email: "one@example.invalid,two@example.invalid" }, "Email").address).toBe("");
  expect(recipientContact({ ...second, phone: "09876543211" }, "WhatsApp").address).toBe("");
  expect(recipientContact({ ...second, preferredChannel: "Phone" }, "Preferred").address).toBe("");
  expect(() => buildOutreachDraft(first, "Preferred", "Open {PortalLink}")).toThrow("placeholder");
});

test("the broadcast client prepares only recipient metadata and records handoff separately", async () => {
  const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async () => new Response(JSON.stringify({ ok: true })));
  try {
    const gateway = createBroadcastClient({ endpoint: "https://assetarray.onrender.com", accessToken: "fixture" });
    await gateway.prepare("fixture-unique-id-1234", "Preferred", [{ clientId: "first", channel: "Email", ready: true }]);
    await gateway.recordHandoff("campaign-id", "delivery-id");
    expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify({
      requestId: "fixture-unique-id-1234", channel: "Preferred", recipients: [{ clientId: "first", channel: "Email", ready: true }],
    }));
    expect(fetchMock.mock.calls[1][0]).toBe("https://assetarray.onrender.com/api/broadcast/campaign-id/recipients/delivery-id/handoff");
  } finally {
    fetchMock.mockRestore();
  }
});
