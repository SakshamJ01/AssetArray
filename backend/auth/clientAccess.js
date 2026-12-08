const { normalizeRole, hasPermission, ROLES, PERMISSIONS } = require("./rbac");

function clientAccessFilter(req) {
  return normalizeRole(req.user.role) === ROLES.ADMIN ? {} : { assignedUserIds: req.user.id };
}

function validResourceId(id) {
  return typeof id === "string" && id.length <= 200 && Boolean(id.trim());
}

function missingClient() {
  return Object.assign(new Error("Client not found."), { status: 404 });
}

function createClientAccess(dbManager) {
  function collection(name) {
    const result = dbManager.getCollection(name);
    if (!result) throw Object.assign(new Error("Client access storage is unavailable."), { status: 503 });
    return result;
  }

  async function check(req, clientId, links = {}) {
    if (!validResourceId(clientId)) throw missingClient();
    const firmId = req.tenant.firmId;
    const client = await collection("clients").findOne(
      { firmId, id: clientId, ...clientAccessFilter(req) },
      { projection: { id: 1, householdId: 1, assignedUserIds: 1, _id: 0 } },
    );
    if (!client) throw missingClient();
    if (links.householdId != null && (!validResourceId(links.householdId) ||
        client.householdId !== links.householdId ||
        !await collection("households").findOne({ firmId, id: links.householdId }, { projection: { _id: 1 } }))) {
      throw Object.assign(new Error("Invalid client household."), { status: 400 });
    }
    if (links.portfolioId != null && (!validResourceId(links.portfolioId) ||
        !await collection("portfolios").findOne({ firmId, id: links.portfolioId, clientId }, { projection: { _id: 1 } }))) {
      throw Object.assign(new Error("Invalid client portfolio."), { status: 400 });
    }
    return client;
  }

  async function scopeFilters(req, filters) {
    if (normalizeRole(req.user.role) === ROLES.ADMIN) return filters;
    if (filters.clientId !== undefined) {
      await check(req, filters.clientId);
      return filters;
    }
    const clients = await collection("clients").find(
      { firmId: req.tenant.firmId, ...clientAccessFilter(req) }, { projection: { id: 1, _id: 0 } },
    ).toArray();
    return { ...filters, clientId: { $in: clients.map(client => client.id).filter(validResourceId) } };
  }

  async function checkTaskAssignee(req, client, userId) {
    const user = validResourceId(userId) && await collection("users").findOne({
      firmId: req.tenant.firmId, id: userId, active: true,
    }, { projection: { role: 1, status: 1, _id: 0 } });
    const eligible = user && (!user.status || user.status === "ACTIVE") &&
      hasPermission(user.role, PERMISSIONS.TASKS_WRITE) &&
      (normalizeRole(user.role) === ROLES.ADMIN ||
        (Array.isArray(client.assignedUserIds) && client.assignedUserIds.includes(userId)));
    if (!eligible) throw Object.assign(new Error("Assignee must be an active task writer with client access."), { status: 400 });
  }

  async function checkExisting(req, record) {
    if (normalizeRole(req.user.role) === ROLES.ADMIN) return;
    try {
      await check(req, record.clientId);
    } catch (error) {
      if (error.status !== 404) throw error;
      throw Object.assign(new Error("Record not found."), { status: 404 });
    }
  }

  return { check, checkExisting, scopeFilters, checkTaskAssignee };
}

module.exports = { createClientAccess, clientAccessFilter, validResourceId };
