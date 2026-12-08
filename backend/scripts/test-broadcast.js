async function testBroadcast() {
  try {
    // Credentials come from the local backend/.env only — never hardcoded.
    const username = process.env.ADMIN_USERNAME || "admin";
    const password = process.env.ADMIN_PASSWORD;
    if (!password) {
      throw new Error("ADMIN_PASSWORD is required in the environment for this smoke test.");
    }
    console.log("1. Logging in as admin...");
    const loginRes = await fetch("http://localhost:4000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });

    const loginData = await loginRes.json();
    if (!loginRes.ok) {
      throw new Error(`Login failed: ${JSON.stringify(loginData)}`);
    }
    console.log("Logged in successfully! Token acquired.");

    const token = loginData.accessToken;

    console.log("\n2. Preparing a synthetic campaign...");
    const campaignPayload = {
      channel: "Preferred",
      requestId: require("node:crypto").randomUUID(),
      recipients: [
        { clientId: "fixture-email", channel: "Email", ready: true },
        { clientId: "fixture-missing", channel: "Preferred", ready: false },
      ],
    };

    const broadcastRes = await fetch("http://localhost:4000/api/broadcast", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(campaignPayload),
    });

    const broadcastData = await broadcastRes.json();
    if (!broadcastRes.ok) {
      throw new Error(`Broadcast failed: ${JSON.stringify(broadcastData)}`);
    }
    console.log("Broadcast Campaign Result:", JSON.stringify(broadcastData, null, 2));

    console.log("\n3. Fetching broadcast campaign history...");
    const historyRes = await fetch("http://localhost:4000/api/broadcast/history?limit=5", {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const historyData = await historyRes.json();
    if (!historyRes.ok) {
      throw new Error(`History fetch failed: ${JSON.stringify(historyData)}`);
    }
    const campaigns = historyData.campaigns || [];
    console.log(`Retrieved ${campaigns.length} campaign(s) from history.`);
    console.log("Latest campaign in history:", JSON.stringify(campaigns[0], null, 2));

    console.log("\n>>> SYNTHETIC CAMPAIGN PREPARATION AND HISTORY PASSED <<<");
  } catch (err) {
    console.error("Test failed:", err);
    process.exit(1);
  }
}

testBroadcast();
