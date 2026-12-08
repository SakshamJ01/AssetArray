import { reviewClientIdentities } from "../src/services/clientIdentityReview";
import type { Client } from "../src/types/wealth";

const local = (id: string, name: string, fields: Partial<Client> = {}) => ({
  id, name, portfolio: [], email: "", phone: "", ...fields,
} as Client);

describe("Client identity migration review", () => {
  test("compares exact stable IDs and lists field differences without returning contact values", () => {
    const device = [
      local("exact", "Same"),
      local("changed", "Previous", { email: "device@example.test" }),
      local("old_id", "Identical Name"),
    ];
    const rows = reviewClientIdentities(device, [
      { id: "exact", name: "Same", email: null },
      { id: "changed", name: "Updated", email: "server@example.test" },
      { id: "new_id", name: "Identical Name" },
    ]);
    expect(rows).toEqual([
      { id: "exact", name: "Same", status: "Match", differences: [] },
      { id: "changed", name: "Previous", status: "Different identity fields", differences: ["name", "email"] },
      { id: "old_id", name: "Identical Name", status: "Device only" },
      { id: "new_id", name: "Identical Name", status: "Server only" },
    ]);
    expect(device[1].email).toBe("device@example.test");
  });

  test("does not pair duplicate or invalid IDs and omits known local demo and test records", () => {
    const rows = reviewClientIdentities([
      local("a", "One"), local("a", "Two"),
      local("", "Blank"), local("unified-discretionary", "Aggregate"),
      local("test", "E2E_TEST Sample"),
    ], [
      { id: "a", name: "One" },
      { id: "b", name: "One" }, { id: "b", name: "Two" },
      { id: "", name: "Blank" },
    ]);
    expect(rows.map(row => [row.id, row.status])).toEqual([
      ["a", "Duplicate ID"], ["", "Invalid ID"], ["b", "Duplicate ID"],
    ]);
  });
});
