const { normalizeRole, ROLES } = require("../auth/rbac");

function validResourceId(id) {
  return typeof id === "string" && id.trim().length > 0 && id.length <= 200;
}

function notFoundError(message = "Client not found.") {
  return Object.assign(new Error(message), { status: 404, code: "NOT_FOUND" });
}

function isAdmin(req) {
  return normalizeRole(req?.user?.role) === ROLES.ADMIN;
}

function createCrmAccess(dbManager) {
  function collection(name) {
    const col = dbManager.getCollection(name);
    if (!col) {
      throw Object.assign(new Error("CRM storage is unavailable."), { status: 503, code: "DB_UNAVAILABLE" });
    }
    return col;
  }

  async function getAssignedClientIds(req, session) {
    if (isAdmin(req)) return [];
    const firmId = req.tenant?.firmId;
    if (!firmId || !req.user?.id) return [];
    const rows = await collection("crmClientAssignments")
      .find(
        { firmId, userId: req.user.id, status: "ACTIVE" },
        { session, projection: { _id: 0, clientId: 1 } },
      )
      .toArray();
    return rows.map((row) => row.clientId).filter(validResourceId);
  }

  async function clientScopeFilter(req, session) {
    const firmId = req.tenant?.firmId;
    if (!firmId) {
      throw Object.assign(new Error("Tenant context is required."), { status: 403, code: "TENANT_REQUIRED" });
    }
    if (isAdmin(req)) {
      return { firmId };
    }
    const assignedIds = await getAssignedClientIds(req, session);
    if (assignedIds.length === 0) {
      return { firmId, ownerId: req.user.id };
    }
    return {
      firmId,
      $or: [{ ownerId: req.user.id }, { id: { $in: assignedIds } }],
    };
  }

  async function assertClientAccess(req, clientId, { session } = {}) {
    if (!validResourceId(clientId)) throw notFoundError("Client not found.");
    const firmId = req.tenant?.firmId;
    if (!firmId) throw notFoundError("Client not found.");

    const client = await collection("crmClients").findOne(
      { firmId, id: clientId },
      { session, projection: { _id: 0 } },
    );
    if (!client) throw notFoundError("Client not found.");

    if (isAdmin(req) || client.ownerId === req.user.id) {
      return client;
    }

    const assignment = await collection("crmClientAssignments").findOne(
      { firmId, userId: req.user.id, clientId, status: "ACTIVE" },
      { session, projection: { _id: 1, permissionSet: 1 } },
    );
    if (!assignment) {
      throw notFoundError("Client not found.");
    }
    return client;
  }

  async function listAccessibleClientIds(req, session) {
    const filter = await clientScopeFilter(req, session);
    const clients = await collection("crmClients")
      .find(filter, { session, projection: { _id: 0, id: 1 } })
      .toArray();
    return clients.map((c) => c.id).filter(validResourceId);
  }

  async function childScopeFilter(req, clientId, session) {
    const firmId = req.tenant?.firmId;
    if (!firmId) {
      throw Object.assign(new Error("Tenant context is required."), { status: 403, code: "TENANT_REQUIRED" });
    }
    if (clientId !== undefined && clientId !== null && clientId !== "") {
      await assertClientAccess(req, clientId, { session });
      return { firmId, clientId };
    }
    if (isAdmin(req)) {
      return { firmId };
    }
    const ids = await listAccessibleClientIds(req, session);
    return { firmId, clientId: { $in: ids } };
  }

  return {
    isAdmin,
    validResourceId,
    getAssignedClientIds,
    clientScopeFilter,
    assertClientAccess,
    listAccessibleClientIds,
    childScopeFilter,
  };
}

module.exports = {
  createCrmAccess,
  validResourceId,
  notFoundError,
  isAdmin,
};
