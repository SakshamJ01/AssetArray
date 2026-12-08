/**
 * AssetArray 4.0 — Backend Tasks API Routes
 * Endpoints:
 * GET /api/v4/tasks
 * POST /api/v4/tasks
 * GET /api/v4/tasks/:id
 * PATCH /api/v4/tasks/:id
 */

const express = require("express");
const { randomUUID } = require("node:crypto");
const { enforceTenantScope, requirePermission } = require("../../auth/middleware");
const { auditLogger } = require("../../audit/auditLogger");
const { hasPermission, normalizeRole, PERMISSIONS, ROLES } = require("../../auth/rbac");
const { clientAccessFilter } = require("../../auth/clientAccess");
const { SOURCE: PORTFOLIO_DATE_SOURCE, generatedPrefix } = require("../../portfolios/portfolioReminders");

// In-memory adapter for isolated route tests. The server injects MongoDB.
const tasksStore = new Map();
const taskKey = (firmId, taskId) => JSON.stringify([firmId, taskId]);

function publicTask({ revision, reminderLinkId, reminderSourceCancelled, ...task }) {
  return task;
}

function getStore() {
  return tasksStore;
}

function resetStore() {
  tasksStore.clear();
}

const memoryTaskRepository = {
  async list(tenantId, filters) {
    return [...tasksStore.values()]
      .filter(task => task.tenantId === tenantId && Object.entries(filters).every(([key, value]) => task[key] === value))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ revision, ...task }) => task);
  },
  async get(tenantId, taskId) {
    return tasksStore.get(taskKey(tenantId, taskId));
  },
  async create(task, event) {
    const key = taskKey(task.tenantId, task.taskId);
    if (tasksStore.has(key)) return false;
    tasksStore.set(key, { ...task, revision: 0 });
    if (event) await auditLogger.log(event);
    return true;
  },
  async replace(task, revision, events = []) {
    const key = taskKey(task.tenantId, task.taskId);
    if (tasksStore.get(key)?.revision !== revision) return false;
    tasksStore.set(key, { ...task, revision: revision + 1 });
    for (const event of events) await auditLogger.log(event);
    return true;
  },
};

function createTaskRouter(repository = memoryTaskRepository, access, dbManager) {
  const router = express.Router();

  router.get("/portfolio-reminder-queue", requirePermission(PERMISSIONS.TASKS_READ), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { firmId } = enforceTenantScope(req, {});
      const owner = req.user.id;
      const canWrite = hasPermission(req.user.role, PERMISSIONS.TASKS_WRITE);
      const tasks = await repository.list(firmId, {
        source: PORTFOLIO_DATE_SOURCE, ownerUserId: owner, status: { $ne: "CANCELLED" },
      });
      const ids = [...new Set(tasks.map(task => task.clientId))];
      if (!ids.length) return res.json({ tasks: [] });
      const [clients, links] = await Promise.all([
        dbManager.getCollection("clients").find(
          { firmId, ...clientAccessFilter(req), id: { $in: ids } },
          { projection: { _id: 0, id: 1, name: 1 } },
        ).toArray(),
        dbManager.getCollection("clientIdentityLinks").find(
          { firmId, userId: owner, clientId: { $in: ids } },
          { projection: { _id: 0, clientId: 1, deviceClientId: 1 } },
        ).toArray(),
      ]);
      const clientNames = new Map(clients.map(client => [client.id, client.name]));
      const deviceIds = new Map(links.map(link => [link.clientId, link.deviceClientId]));
      const queue = tasks.filter(task => clientNames.has(task.clientId)).map(task => ({
        taskId: task.taskId, title: task.title, clientName: clientNames.get(task.clientId),
        deviceClientId: deviceIds.get(task.clientId) ?? null, dueAt: task.dueAt, dueTimezone: task.dueTimezone,
        status: task.status, snoozedUntil: task.snoozedUntil ?? null,
        canComplete: canWrite && ["OPEN", "IN_PROGRESS"].includes(task.status),
      }));
      return res.json({ tasks: queue });
    } catch {
      return res.status(503).json({ error: "Portfolio reminders are unavailable." });
    }
  });

  // GET /api/v4/tasks
  router.get("/", requirePermission("tasks:read"), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const filters = {};
      for (const field of ["clientId", "householdId", "portfolioId", "status", "priority", "source"]) {
        const value = req.query[field];
        if (value !== undefined && typeof value !== "string") {
          return res.status(400).json({ error: `Invalid task filter: ${field}` });
        }
        if (value) filters[field] = value;
      }
      return res.status(200).json(await repository.list(firmId, access ? await access.scopeFilters(req, filters) : filters));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/tasks
  router.post("/", requirePermission("tasks:write"), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.createdBy || "system";

      const {
        clientId,
        householdId,
        portfolioId,
        title,
        description,
        type,
        priority = "MEDIUM",
        ownerUserId = actorId,
        dueAt,
        source = "MANUAL",
        sourceEntityId,
        evidence
      } = req.body;

      if (!clientId || typeof clientId !== "string") {
        return res.status(400).json({ error: "clientId is required" });
      }
      if (!title || typeof title !== "string" || title.trim().length === 0) {
        return res.status(400).json({ error: "title is required" });
      }
      if (access) {
        const client = await access.check(req, clientId, { householdId, portfolioId });
        await access.checkTaskAssignee(req, client, ownerUserId);
      }

      const taskId = req.body.taskId ?? `task_${randomUUID()}`;
      if (typeof taskId !== "string" || !taskId.trim() || taskId.length > 200) {
        return res.status(400).json({ error: "Invalid task ID" });
      }
      if (taskId.startsWith("task_fu_") || taskId.startsWith(generatedPrefix)) {
        return res.status(400).json({ error: "Reserved task ID" });
      }
      if (typeof source !== "string" || source === PORTFOLIO_DATE_SOURCE) {
        return res.status(400).json({ error: "Invalid or reserved task source" });
      }
      const now = new Date().toISOString();

      const task = {
        taskId,
        tenantId: firmId,
        clientId,
        householdId,
        portfolioId,
        title: title.trim(),
        description: description || "",
        type: type || "ADVISOR_TASK",
        priority,
        status: "OPEN",
        ownerUserId,
        createdBy: actorId,
        dueAt,
        source,
        sourceEntityId,
        evidence,
        createdAt: now,
        updatedAt: now
      };

      if (!await repository.create(task, {
        firmId,
        actorId,
        action: "TASK_CREATED",
        entityType: "TASK",
        entityId: taskId,
        details: { clientId, title: task.title, priority: task.priority, source: task.source }
      })) return res.status(409).json({ error: "Task already exists" });

      return res.status(201).json(task);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // GET /api/v4/tasks/:id
  router.get("/:id", requirePermission("tasks:read"), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const taskId = req.params.id;

      const storedTask = await repository.get(firmId, taskId);
      const { revision, ...task } = storedTask || {};
      if (!storedTask || task.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, task);

      return res.status(200).json(publicTask(task));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // PATCH /api/v4/tasks/:id
  router.patch("/:id", requirePermission("tasks:write"), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || "system";
      const taskId = req.params.id;

      const storedTask = await repository.get(firmId, taskId);
      const { revision, ...task } = storedTask || {};
      if (!storedTask || task.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      if (access) {
        await access.checkExisting(req, task);
        if (normalizeRole(req.user.role) !== ROLES.ADMIN && task.ownerUserId !== actorId) {
          return res.status(403).json({ error: "Only the task assignee or a firm administrator can update this task." });
        }
      }

      const { status, ownerUserId, completionNote, snoozedUntil, blockReason, cancellationReason, title, description, priority } = req.body;
      if ((title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 250)) ||
          (description !== undefined && (typeof description !== "string" || description.length > 5000)) ||
          (ownerUserId !== undefined && (typeof ownerUserId !== "string" || !ownerUserId.trim())) ||
          (priority !== undefined && !["LOW", "MEDIUM", "HIGH", "URGENT"].includes(priority))) {
        return res.status(400).json({ error: "Invalid task update." });
      }
      const now = new Date().toISOString();
      const auditEvents = [];

      if (status && status !== task.status) {
        if (status === "OPEN" && task.source === PORTFOLIO_DATE_SOURCE && task.reminderSourceCancelled) {
          return res.status(400).json({ error: "Re-enable the reminder through its shared portfolio date." });
        }
        if (status === "OPEN" && task.source === PORTFOLIO_DATE_SOURCE && task.status === "DONE") {
          return res.status(400).json({ error: "A completed portfolio reminder stays in task history." });
        }
        // State machine check
        const validTransitions = {
          OPEN: ["IN_PROGRESS", "SNOOZED", "BLOCKED", "CANCELLED", "DONE"],
          IN_PROGRESS: ["BLOCKED", "SNOOZED", "CANCELLED", "DONE", "OPEN"],
          SNOOZED: ["OPEN", "IN_PROGRESS", "CANCELLED"],
          BLOCKED: ["OPEN", "IN_PROGRESS", "CANCELLED"],
          DONE: ["OPEN"],
          CANCELLED: ["OPEN"]
        };

        const allowed = validTransitions[task.status] || [];
        if (!allowed.includes(status)) {
          return res.status(400).json({
            error: `Illegal task state transition from ${task.status} to ${status}`
          });
        }

        const priorStatus = task.status;
        task.status = status;
        if (status === "DONE") {
          task.completedAt = now;
          task.completionNote = completionNote || task.completionNote;
        } else if (status === "SNOOZED") {
          if (typeof snoozedUntil !== "string" || !Number.isFinite(Date.parse(snoozedUntil)) || Date.parse(snoozedUntil) <= Date.now()) {
            return res.status(400).json({ error: "snoozedUntil is required when snoozing a task" });
          }
          task.snoozedUntil = snoozedUntil;
        } else if (status === "BLOCKED") {
          task.blockReason = blockReason || "Blocked";
        } else if (status === "CANCELLED") {
          task.cancellationReason = cancellationReason || "Cancelled";
        }

        auditEvents.push({
          firmId,
          actorId,
          action: status === "DONE" ? "TASK_COMPLETED" : "TASK_STATUS_CHANGED",
          entityType: "TASK",
          entityId: taskId,
          details: { clientId: task.clientId, priorStatus, newStatus: status, note: completionNote }
        });
      }

      if (ownerUserId && ownerUserId !== task.ownerUserId) {
        if (access) {
          const client = await access.check(req, task.clientId);
          await access.checkTaskAssignee(req, client, ownerUserId);
        }
        const priorOwner = task.ownerUserId;
        task.ownerUserId = ownerUserId;
        auditEvents.push({
          firmId,
          actorId,
          action: "TASK_ASSIGNED",
          entityType: "TASK",
          entityId: taskId,
          details: { clientId: task.clientId, priorOwner, newOwner: ownerUserId }
        });
      }

      const editedFields = [];
      if (title && title.trim() !== task.title) {
        task.title = title.trim();
        editedFields.push("title");
      }
      if (description !== undefined && description !== task.description) {
        task.description = description;
        editedFields.push("description");
      }
      if (priority && priority !== task.priority) {
        task.priority = priority;
        editedFields.push("priority");
      }
      if (editedFields.length) {
        auditEvents.push({
          firmId, actorId, action: "TASK_UPDATED", entityType: "TASK", entityId: taskId,
          details: { clientId: task.clientId, editedFields },
        });
      }
      if (!auditEvents.length) return res.status(200).json(publicTask(task));
      task.updatedAt = now;

      if (!await repository.replace(task, revision, auditEvents)) {
        return res.status(409).json({ error: "Task changed. Reload it and retry." });
      }
      return res.status(200).json(publicTask(task));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createTaskRouter, getStore, resetStore, taskKey, memoryTaskRepository };
