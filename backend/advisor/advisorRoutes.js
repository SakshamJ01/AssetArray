const express = require("express");
const { randomUUID } = require("node:crypto");
const { requirePermission } = require("../auth/middleware");
const { PERMISSIONS } = require("../auth/rbac");
const { validResourceId } = require("../auth/clientAccess");

const TASK_STATES = ["OPEN", "IN_PROGRESS", "WAITING", "DONE", "CANCELLED", "SNOOZED"];
const CLOSED_TASKS = new Set(["DONE", "CANCELLED"]);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const scope = req => ({ firmId: req.tenant.firmId, userId: req.user.id });
const text = (value, max) => typeof value === "string" && value.length <= max && Boolean(value.trim());
const publicFields = { _id: 0 };

function respond(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 499 ? error.status : 503;
      return res.status(status).json({ error: status === 503 ? "Advisor workflow storage is unavailable." : error.message });
    }
  };
}

function summarize(tasks, asOf = new Date().toISOString()) {
  const active = tasks.filter(task => !CLOSED_TASKS.has(task.status));
  return {
    ok: true,
    asOf,
    openCriticalAlerts: active.filter(task => task.severity === "critical").length,
    openHighPriorityTasks: active.filter(task => task.priority === "HIGH").length,
    clientsNeedingReview: new Set(active.map(task => task.clientId)
      .filter(id => validResourceId(id) && id !== "unassigned")).size,
    goalWarnings: active.filter(task => task.type === "GOAL_WARNING").length,
    taxOpportunities: null,
    totalActiveTasks: active.length,
  };
}

function createAdvisorRouter({ dbManager, access, commit }) {
  const router = express.Router();
  const collection = name => dbManager.getCollection(name);
  async function filters(req, session) {
    const clientIds = await access.listClientIds(req, session);
    return { ...scope(req), clientId: { $in: [...clientIds, null, "unassigned"] } };
  }

  async function clientLink(req, clientId, fallback, session) {
    if (clientId == null || (fallback === "unassigned" && clientId === "unassigned")) {
      if (fallback === undefined) fail(400, "A client ID is required.");
      return { clientId: fallback, clientName: fallback === "unassigned" ? "Private Client" : null };
    }
    if (!validResourceId(clientId)) fail(400, "Invalid client ID.");
    const client = await access.check(req, clientId, {}, session);
    return { clientId: client.id, clientName: client.name || null };
  }

  const event = (req, record, action, entityType) => ({
    firmId: req.tenant.firmId, actorId: req.user.id, action, entityType, entityId: record.id,
    details: { clientId: record.clientId ?? null, ...(record.status ? { status: record.status } : {}) },
  });

  async function insert(req, name, record, clientId, fallback, action, entityType) {
    return commit(async session => {
      const link = await clientLink(req, clientId, fallback, session);
      const saved = { ...record, ...scope(req), ...link };
      await collection(name).insertOne({ ...saved }, { session });
      return saved;
    }, saved => event(req, saved, action, entityType));
  }

  async function loadTasks(req) {
    return collection("advisorTasks").find(await filters(req), { projection: publicFields })
      .sort({ priorityScore: -1 }).toArray();
  }

  router.get("/summary", requirePermission(PERMISSIONS.TASKS_READ), respond(async (req, res) => {
    return res.json(summarize(await loadTasks(req)));
  }));

  router.get("/tasks", requirePermission(PERMISSIONS.TASKS_READ), respond(async (req, res) => {
    const tasks = await loadTasks(req);
    return res.json({ ok: true, total: tasks.length, tasks });
  }));

  router.post("/tasks", requirePermission(PERMISSIONS.TASKS_WRITE), respond(async (req, res) => {
    const { title, clientId, type, priority, description, priorityScore, reason, evidence, dueAt } = req.body || {};
    if (!text(title, 250) || (priorityScore !== undefined && !Number.isFinite(Number(priorityScore))) ||
        (dueAt !== undefined && (typeof dueAt !== "string" || !Number.isFinite(Date.parse(dueAt))))) {
      fail(400, "A valid task title, priority score, and due date are required when supplied.");
    }
    const createdAt = new Date().toISOString();
    const task = await insert(req, "advisorTasks", {
      id: `task_${randomUUID()}`, title: title.trim(), type: type || "PORTFOLIO_REVIEW", priority: priority || "MEDIUM",
      description: description || "", priorityScore: Number(priorityScore ?? 50), reason: reason || "Scheduled advisor action",
      evidence: evidence || {}, status: "OPEN", createdAt, dueAt: dueAt || createdAt.slice(0, 10),
    }, clientId, "unassigned", "ADVISOR_TASK_CREATED", "ADVISOR_TASK");
    return res.status(201).json({ ok: true, task });
  }));

  router.patch("/tasks/:id", requirePermission(PERMISSIONS.TASKS_WRITE), respond(async (req, res) => {
    const { status, notes } = req.body || {};
    if ((status !== undefined && !TASK_STATES.includes(status)) ||
        (notes !== undefined && (typeof notes !== "string" || notes.length > 5000)) ||
        (status === undefined && notes === undefined)) fail(400, "Invalid task status or notes.");
    const task = await commit(async session => {
      const updatedAt = new Date().toISOString();
      const update = { updatedAt };
      if (status !== undefined) update.status = status;
      if (notes !== undefined) update.notes = notes;
      const saved = await collection("advisorTasks").findOneAndUpdate(
        { ...await filters(req, session), id: req.params.id }, { $set: update },
        { session, returnDocument: "after", projection: publicFields },
      );
      if (!saved) fail(404, "Task not found or access denied.");
      return saved;
    }, saved => event(req, saved, "ADVISOR_TASK_UPDATED", "ADVISOR_TASK"));
    return res.json({ ok: true, task });
  }));

  router.get("/activity", requirePermission(PERMISSIONS.CLIENT_READ), respond(async (req, res) => {
    const limit = Number(req.query.limit ?? 50);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail(400, "Invalid activity limit.");
    const activities = await collection("advisorActivity").find(await filters(req), { projection: publicFields })
      .sort({ timestamp: -1 }).limit(limit).toArray();
    return res.json({ ok: true, total: activities.length, activities });
  }));

  router.post("/activity", requirePermission(PERMISSIONS.CLIENT_WRITE), respond(async (req, res) => {
    const { clientId, type, title, description, metadata } = req.body || {};
    if (!text(title, 250) || !text(type, 100)) fail(400, "A valid title and activity type are required.");
    const activity = await insert(req, "advisorActivity", {
      id: `act_${randomUUID()}`, type: type.trim(), title: title.trim(), description: String(description || "").trim(),
      timestamp: new Date().toISOString(), actor: "Advisor", metadata: metadata || {},
    }, clientId, null, "ADVISOR_ACTIVITY_RECORDED", "ADVISOR_ACTIVITY");
    return res.status(201).json({ ok: true, activity });
  }));

  router.get("/decisions", requirePermission(PERMISSIONS.DECISIONS_READ), respond(async (req, res) => {
    const decisions = await collection("advisorDecisions").find(await filters(req), { projection: publicFields })
      .sort({ createdAt: -1 }).toArray();
    return res.json({ ok: true, total: decisions.length, decisions });
  }));

  router.post("/decisions", requirePermission(PERMISSIONS.DECISIONS_WRITE), respond(async (req, res) => {
    const { clientId, issue, evidence, decision, rationale, advisorFollowUp } = req.body || {};
    if (!validResourceId(clientId) || !text(issue, 5000) || !text(decision, 5000)) {
      fail(400, "A client ID, issue, and decision are required.");
    }
    const createdAt = new Date().toISOString();
    const saved = await insert(req, "advisorDecisions", {
      id: `dec_${randomUUID()}`, createdAt, date: createdAt.slice(0, 10), issue: issue.trim(),
      evidence: String(evidence || "").trim(), decision: decision.trim(), rationale: String(rationale || "").trim(),
      advisorFollowUp: String(advisorFollowUp || "").trim(), status: "RECORDED",
    }, clientId, undefined, "ADVISOR_DECISION_RECORDED", "ADVISOR_DECISION");
    return res.status(201).json({ ok: true, decision: saved });
  }));

  router.post("/brief", requirePermission(PERMISSIONS.TASKS_READ), respond(async (req, res) => {
    const { asOf, openCriticalAlerts, openHighPriorityTasks, clientsNeedingReview, goalWarnings } = summarize(await loadTasks(req));
    const date = asOf.slice(0, 10);
    const groundedClaims = [
      { sourceMetric: "advisor.openCriticalAlerts", value: openCriticalAlerts, unit: "alerts", asOf },
      { sourceMetric: "advisor.openHighPriorityTasks", value: openHighPriorityTasks, unit: "tasks", asOf },
      { sourceMetric: "advisor.clientsNeedingReview", value: clientsNeedingReview, unit: "clients", asOf },
      { sourceMetric: "advisor.goalWarnings", value: goalWarnings, unit: "goals", asOf },
    ];
    let headline = "No Critical or High-Priority Tasks Open";
    if (openCriticalAlerts > 0) headline = `${openCriticalAlerts} Critical Alerts Require Review`;
    else if (openHighPriorityTasks > 0) headline = `${openHighPriorityTasks} High-Priority Tasks Open`;
    return res.json({ ok: true, brief: {
      date, headline, summary: `Advisor task summary for ${date}. ${openCriticalAlerts} critical alerts and ${openHighPriorityTasks} high-priority tasks are open.`,
      openCriticalAlerts, openHighPriorityTasks, clientsNeedingReview, goalWarnings, taxOpportunities: null,
      groundedClaims, methodologyVersion: "advisor-brief-verified-tasks-v1",
    } });
  }));

  return router;
}

module.exports = { createAdvisorRouter };
