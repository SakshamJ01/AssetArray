/**
 * AssetArray 4.0 — Backend Meeting Workspace API Routes
 * Endpoints:
 * GET /api/v4/meetings
 * POST /api/v4/meetings
 * GET /api/v4/meetings/:id
 * PATCH /api/v4/meetings/:id
 * POST /api/v4/meetings/:id/start
 * POST /api/v4/meetings/:id/complete
 */

const express = require("express");
const { randomUUID } = require("node:crypto");
const { enforceTenantScope, requirePermission } = require("../../auth/middleware");
const { PERMISSIONS } = require("../../auth/rbac");
const { auditLogger } = require("../../audit/auditLogger");
const { memoryTaskRepository } = require("../tasks/taskRoutes");

const meetingsStore = new Map();
const meetingKey = (firmId, meetingId) => JSON.stringify([firmId, meetingId]);

function getStore() {
  return meetingsStore;
}

function resetStore() {
  meetingsStore.clear();
}

const memoryMeetingRepository = {
  async list(tenantId, filters) {
    return [...meetingsStore.values()]
      .filter(meeting => meeting.tenantId === tenantId && Object.entries(filters).every(([key, value]) => meeting[key] === value))
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
  },
  async get(tenantId, meetingId) {
    return structuredClone(meetingsStore.get(meetingKey(tenantId, meetingId)));
  },
  async create(meeting, event) {
    const key = meetingKey(meeting.tenantId, meeting.meetingId);
    if (meetingsStore.has(key)) return false;
    meetingsStore.set(key, structuredClone({ ...meeting, revision: 0 }));
    if (event) await auditLogger.log(event);
    return true;
  },
  async replace(meeting, revision, event) {
    const key = meetingKey(meeting.tenantId, meeting.meetingId);
    if (meetingsStore.get(key)?.revision !== revision) return false;
    meetingsStore.set(key, structuredClone({ ...meeting, revision: revision + 1 }));
    if (event) await auditLogger.log(event);
    return true;
  },
};

function publicMeeting({ revision, completionPlan, ...meeting }) {
  return { ...meeting, ...(completionPlan ? { completionPending: true } : {}) };
}

function meetingEvent(meeting, actorId, action, details = {}) {
  return {
    firmId: meeting.tenantId,
    actorId,
    action,
    entityType: "MEETING",
    entityId: meeting.meetingId,
    details: { clientId: meeting.clientId, ...details },
  };
}

function createMeetingRouter(taskRepository = memoryTaskRepository, meetings = memoryMeetingRepository, access) {
  const router = express.Router();

  // GET /api/v4/meetings
  router.get("/", requirePermission(PERMISSIONS.CLIENT_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const filters = {};
      for (const field of ["clientId", "status"]) {
        const value = req.query[field];
        if (value !== undefined && typeof value !== "string") {
          return res.status(400).json({ error: "Invalid meeting filter" });
        }
        if (value) filters[field] = value;
      }
      const results = await meetings.list(firmId, access ? await access.scopeFilters(req, filters) : filters);
      return res.status(200).json(results.map(publicMeeting));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/meetings
  router.post("/", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.createdBy || "system";

      const { clientId, householdId, title, scheduledAt, participants = [], agenda = [], preMeetingSnapshot } = req.body;

      if (typeof clientId !== "string" || !clientId.trim()) return res.status(400).json({ error: "clientId is required" });
      await access?.check(req, clientId, { householdId });
      if (typeof title !== "string" || !title.trim() || title.length > 250) return res.status(400).json({ error: "Invalid meeting title" });
      if (typeof scheduledAt !== "string" || !Number.isFinite(Date.parse(scheduledAt))) {
        return res.status(400).json({ error: "Valid scheduledAt timestamp is required" });
      }
      if (!Array.isArray(participants) || participants.length > 100 ||
          participants.some((participant) => typeof participant !== "string" || !participant.trim()) ||
          !Array.isArray(agenda) || agenda.length > 100 ||
          agenda.some((item) => typeof (item?.title ?? item) !== "string" || !(item?.title ?? item).trim())) {
        return res.status(400).json({ error: "Invalid participants or agenda" });
      }

      const meetingId = req.body.meetingId ?? `mtg_${randomUUID()}`;
      if (typeof meetingId !== "string" || !meetingId.trim() || meetingId.length > 200) {
        return res.status(400).json({ error: "Invalid meeting ID" });
      }
      const now = new Date().toISOString();

      const meeting = {
        meetingId,
        tenantId: firmId,
        clientId,
        householdId,
        title: title.trim(),
        status: "SCHEDULED",
        participants: participants.length > 0 ? participants : [actorId],
        scheduledAt: new Date(scheduledAt).toISOString(),
        agenda: agenda.map((a, i) => ({ id: `ag_${i + 1}`, title: (a?.title ?? a).trim(), completed: false })),
        preMeetingSnapshot: preMeetingSnapshot || null,
        notes: [],
        decisions: [],
        tasks: [],
        createdAt: now,
        updatedAt: now
      };

      const event = meetingEvent(meeting, actorId, "MEETING_SCHEDULED", {
        title: meeting.title, scheduledAt: meeting.scheduledAt,
      });
      if (!await meetings.create(meeting, event)) return res.status(409).json({ error: "Meeting already exists" });

      return res.status(201).json(meeting);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // GET /api/v4/meetings/:id
  router.get("/:id", requirePermission(PERMISSIONS.CLIENT_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const meetingId = req.params.id;

      const meeting = await meetings.get(firmId, meetingId);
      if (!meeting || meeting.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, meeting);

      return res.status(200).json(publicMeeting(meeting));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // PATCH /api/v4/meetings/:id (add notes, check agenda)
  router.patch("/:id", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const meetingId = req.params.id;
      const actorId = req.user?.id || "system";

      const meeting = await meetings.get(firmId, meetingId);
      if (!meeting || meeting.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, meeting);

      if (meeting.completionPlan) return res.status(409).json({ error: "Meeting completion is pending." });
      if (meeting.status === "COMPLETED" || meeting.status === "CANCELLED") {
        return res.status(400).json({ error: `Cannot modify a ${meeting.status} meeting record` });
      }

      const { note, agenda, title, participants } = req.body;
      if ((note !== undefined && (typeof note !== "string" || note.length > 10000)) ||
          (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 250)) ||
          (participants !== undefined && (!Array.isArray(participants) || participants.length > 100 ||
            participants.some((participant) => typeof participant !== "string" || !participant.trim()))) ||
          (agenda !== undefined && (!Array.isArray(agenda) || agenda.length > 100 ||
            agenda.some((item) => !item || typeof item.id !== "string" ||
              typeof item.title !== "string" || !item.title.trim() || typeof item.completed !== "boolean")))) {
        return res.status(400).json({ error: "Invalid meeting update" });
      }
      const now = new Date().toISOString();

      if (note && note.trim().length > 0) {
        meeting.notes.push({
          id: `note_${randomUUID()}`,
          authorId: actorId,
          content: note.trim(),
          createdAt: now
        });
      }

      if (agenda && Array.isArray(agenda)) {
        meeting.agenda = agenda;
      }

      if (title) meeting.title = title.trim();
      if (participants && Array.isArray(participants)) meeting.participants = participants;

      meeting.updatedAt = now;
      const event = meetingEvent(meeting, actorId, "MEETING_UPDATED", {
        editedFields: ["note", "agenda", "title", "participants"].filter(field => req.body[field] !== undefined),
      });
      if (!await meetings.replace(meeting, meeting.revision, event)) {
        return res.status(409).json({ error: "Meeting changed. Reload and retry." });
      }

      return res.status(200).json(publicMeeting(meeting));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/meetings/:id/start
  router.post("/:id/start", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || "system";
      const meetingId = req.params.id;

      const meeting = await meetings.get(firmId, meetingId);
      if (!meeting || meeting.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, meeting);

      if (meeting.completionPlan) return res.status(409).json({ error: "Meeting completion is pending." });
      if (meeting.status === "COMPLETED" || meeting.status === "CANCELLED") {
        return res.status(400).json({ error: "Cannot start a closed meeting" });
      }
      if (meeting.status === "IN_PROGRESS") return res.status(200).json(publicMeeting(meeting));

      const now = new Date().toISOString();
      meeting.status = "IN_PROGRESS";
      meeting.startedAt = meeting.startedAt || now;
      meeting.updatedAt = now;

      const event = meetingEvent(meeting, actorId, "MEETING_STARTED", { title: meeting.title });
      if (!await meetings.replace(meeting, meeting.revision, event)) {
        return res.status(409).json({ error: "Meeting changed. Reload and retry." });
      }

      return res.status(200).json(publicMeeting(meeting));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/meetings/:id/complete
  router.post("/:id/complete", requirePermission(PERMISSIONS.CLIENT_WRITE), requirePermission(PERMISSIONS.TASKS_WRITE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || "system";
      const meetingId = req.params.id;
      const { followUpTasks = [] } = req.body;

      const meeting = await meetings.get(firmId, meetingId);
      if (!meeting || meeting.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, meeting);

      if (meeting.status === "COMPLETED") {
        return res.status(409).json({ error: "Meeting is already completed (duplicate completion prevented)" });
      }

      if (meeting.status === "CANCELLED") return res.status(400).json({ error: "Cannot complete a cancelled meeting" });

      if (!meeting.completionPlan) {
        if (!Array.isArray(followUpTasks) || followUpTasks.length > 50 || followUpTasks.some(item =>
          !item || typeof item.title !== "string" || !item.title.trim() || item.title.length > 250 ||
          (item.description !== undefined && (typeof item.description !== "string" || item.description.length > 5000)) ||
          (item.priority !== undefined && !["LOW", "MEDIUM", "HIGH", "URGENT"].includes(item.priority)) ||
          (item.dueDays !== undefined && (!Number.isInteger(item.dueDays) || item.dueDays < 0 || item.dueDays > 3650))
        )) {
          return res.status(400).json({ error: "Invalid meeting follow-up tasks" });
        }
        const plannedAt = new Date().toISOString();
        const tasks = followUpTasks.map((item, index) => {
          const dueDate = new Date(plannedAt);
          dueDate.setUTCDate(dueDate.getUTCDate() + (item.dueDays ?? 3));
          return {
            taskId: `task_fu_${meetingId}_${index + 1}`,
            tenantId: firmId,
            clientId: meeting.clientId,
            householdId: meeting.householdId,
            title: item.title.trim(),
            description: item.description || `Follow-up from meeting: ${meeting.title}`,
            type: "MEETING_FOLLOW_UP",
            priority: item.priority || "MEDIUM",
            status: "OPEN",
            ownerUserId: actorId,
            createdBy: actorId,
            dueAt: dueDate.toISOString(),
            source: "MEETING_FOLLOW_UP",
            sourceEntityId: meetingId,
            evidence: {
              sourceType: "MEETING_FOLLOW_UP",
              sourceId: meetingId,
              details: { meetingTitle: meeting.title },
            },
            createdAt: plannedAt,
            updatedAt: plannedAt,
          };
        });
        meeting.completionPlan = { tasks };
        meeting.updatedAt = plannedAt;
        const event = meetingEvent(meeting, actorId, "MEETING_COMPLETION_PLANNED", { followUpTaskCount: tasks.length });
        if (!await meetings.replace(meeting, meeting.revision, event)) {
          return res.status(409).json({ error: "Meeting changed. Retry completion." });
        }
        meeting.revision++;
      }

      const createdTaskIds = [];
      for (const task of meeting.completionPlan.tasks) {
        const { taskId } = task;
        const inserted = await taskRepository.create(task, {
          firmId,
          actorId,
          action: "TASK_CREATED",
          entityType: "TASK",
          entityId: taskId,
          details: { clientId: meeting.clientId, source: "MEETING_FOLLOW_UP", meetingId },
        });
        if (!inserted) {
          const existing = await taskRepository.get(firmId, taskId);
          if (existing?.source !== "MEETING_FOLLOW_UP" || existing.sourceEntityId !== meetingId) {
            return res.status(409).json({ error: "Follow-up task ID is already in use" });
          }
        }
        createdTaskIds.push(taskId);
      }

      const now = new Date().toISOString();
      delete meeting.completionPlan;
      meeting.status = "COMPLETED";
      meeting.endedAt = now;
      meeting.updatedAt = now;
      meeting.tasks = [...(meeting.tasks || []), ...createdTaskIds];
      const event = meetingEvent(meeting, actorId, "MEETING_COMPLETED", {
        followUpTasksCount: createdTaskIds.length,
      });
      if (!await meetings.replace(meeting, meeting.revision, event)) {
        return res.status(409).json({ error: "Meeting changed. Reload and retry." });
      }

      return res.status(200).json({ meeting: publicMeeting(meeting), followUpTasksCreated: createdTaskIds });
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createMeetingRouter, getStore, resetStore };
