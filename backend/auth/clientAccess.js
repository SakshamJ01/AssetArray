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

function householdMemberIds(household) {
  return [...new Set([
    ...(household.memberClientIds ?? []),
    ...(household.primaryClientId == null ? [] : [household.primaryClientId]),
  ])];
}

function createClientAccess(dbManager) {
  function collection(name) {
    const result = dbManager.getCollection(name);
    if (!result) throw Object.assign(new Error("Client access storage is unavailable."), { status: 503 });
    return result;
  }

  async function check(req, clientId, links = {}, session) {
    if (!validResourceId(clientId)) throw missingClient();
    const firmId = req.tenant.firmId;
    const client = await collection("clients").findOne(
      { firmId, id: clientId, ...clientAccessFilter(req) },
      { session, projection: { id: 1, name: 1, householdId: 1, assignedUserIds: 1, _id: 0 } },
    );
    if (!client) throw missingClient();
    if (links.householdId != null && (!validResourceId(links.householdId) ||
        client.householdId !== links.householdId ||
        !await collection("households").findOne({ firmId, id: links.householdId }, { session, projection: { _id: 1 } }))) {
      throw Object.assign(new Error("Invalid client household."), { status: 400 });
    }
    if (links.portfolioId != null && (!validResourceId(links.portfolioId) ||
        !await collection("portfolios").findOne({ firmId, id: links.portfolioId, clientId }, { session, projection: { _id: 1 } }))) {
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
    return { ...filters, clientId: { $in: await listClientIds(req) } };
  }

  async function listClientIds(req, session) {
    const clients = await collection("clients").find(
      { firmId: req.tenant.firmId, ...clientAccessFilter(req) }, { session, projection: { id: 1, _id: 0 } },
    ).toArray();
    return clients.map(client => client.id).filter(validResourceId);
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

  async function checkExisting(req, record, session, message = "Record not found.") {
    if (normalizeRole(req.user.role) === ROLES.ADMIN) return;
    try {
      await check(req, record.clientId, {}, session);
    } catch (error) {
      if (error.status !== 404) throw error;
      throw Object.assign(new Error(message), { status: 404 });
    }
  }

  async function filterHouseholds(req, households, session) {
    if (normalizeRole(req.user.role) === ROLES.ADMIN || !households.length) return households;
    const candidates = households.filter(household => validResourceId(household.id) &&
      (household.memberClientIds == null || Array.isArray(household.memberClientIds)));
    const explicitByHousehold = new Map(candidates.map(household => [household.id, householdMemberIds(household)]));
    const clients = await collection("clients").find({
      firmId: req.tenant.firmId,
      $or: [
        { householdId: { $in: candidates.map(household => household.id) } },
        { id: { $in: [...new Set([...explicitByHousehold.values()].flat().filter(validResourceId))] } },
      ],
    }, { session, projection: { _id: 0, id: 1, householdId: 1, assignedUserIds: 1 } }).toArray();
    const allowed = new Set();
    const linked = new Map();
    for (const client of clients) {
      if (Array.isArray(client.assignedUserIds) && client.assignedUserIds.includes(req.user.id)) allowed.add(client.id);
      if (!explicitByHousehold.has(client.householdId)) continue;
      const members = linked.get(client.householdId) || [];
      members.push(client.id);
      linked.set(client.householdId, members);
    }
    return candidates.filter(household => {
      const members = [...explicitByHousehold.get(household.id), ...(linked.get(household.id) || [])];
      return members.length > 0 && members.every(id => allowed.has(id));
    });
  }

  async function validateHouseholdMembers(req, household, session) {
    const members = householdMemberIds(household);
    if (!members.length) {
      if (normalizeRole(req.user.role) !== ROLES.ADMIN) {
        throw Object.assign(new Error("A household needs a client member."), { status: 400 });
      }
      return;
    }
    const matched = await collection("clients").countDocuments({
      firmId: req.tenant.firmId, id: { $in: members }, ...clientAccessFilter(req),
      $or: [{ householdId: null }, { householdId: household.id }],
    }, { session });
    if (matched !== members.length) throw Object.assign(new Error("Invalid household members."), { status: 400 });
  }

  return { check, checkExisting, scopeFilters, listClientIds, checkTaskAssignee, filterHouseholds, validateHouseholdMembers };
}

module.exports = { createClientAccess, clientAccessFilter, validResourceId };
