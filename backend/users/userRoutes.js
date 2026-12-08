/**
 * AssetArray 4.0 — User Management & Team Provisioning Routes
 */

const express = require("express");
const crypto = require("crypto");
const { UserModel } = require("./userModel");
const { requirePermission, enforceTenantScope } = require("../auth/middleware");
const { PERMISSIONS, normalizeRole } = require("../auth/rbac");
const { newPasswordSalt, hashPassword } = require("../auth/crypto");

function createUserRouter(dbManager, tokenSecret, commit) {
  const router = express.Router();

  // GET /api/v4/users — List all users belonging to the current firm tenant
  router.get("/", requirePermission(PERMISSIONS.USERS_MANAGE), async (req, res) => {
    try {
      const usersCol = dbManager.getCollection("users");
      const query = enforceTenantScope(req, {});
      const users = await usersCol.find(query).toArray();
      res.json({
        ok: true,
        total: users.length,
        users: users.map((u) => UserModel.toPublic(u)),
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to list firm users." });
    }
  });

  // POST /api/v4/users — Create/provision a new user in the firm
  router.post("/", requirePermission(PERMISSIONS.USERS_MANAGE), async (req, res) => {
    try {
      const usersCol = dbManager.getCollection("users");
      const { username, password, role, fullName, email } = req.body || {};

      if (typeof username !== "string" || !username.trim() || username.length > 200 ||
          typeof password !== "string" || !password || password.length > 256) {
        res.status(400).json({ error: "username and password are required." });
        return;
      }
      const normalizedRole = normalizeRole(role || "ADVISOR");
      if (!normalizedRole) {
        res.status(400).json({ error: "A valid user role is required." });
        return;
      }

      const cleanUsername = String(username).trim().toLowerCase();
      const existing = await usersCol.findOne({ username: cleanUsername });
      if (existing) {
        res.status(409).json({ error: `Username '${cleanUsername}' is already taken.` });
        return;
      }

      const salt = newPasswordSalt();
      const pwdHash = hashPassword(password, salt, tokenSecret);

      const newUser = UserModel.sanitize(
        {
          id: `usr_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
          firmId: req.tenant.firmId,
          username: cleanUsername,
          fullName: fullName || cleanUsername,
          email: email || null,
          role: normalizedRole,
          passwordSalt: salt,
          passwordHash: pwdHash,
          active: true,
          status: "ACTIVE",
          createdAt: new Date().toISOString(),
        },
        req.tenant.firmId
      );

      await commit(async session => {
        await usersCol.insertOne({ ...newUser }, { session });
        return true;
      }, () => ({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "USER_PROVISIONED",
        entityType: "USER",
        entityId: newUser.id,
        metadata: { newRole: newUser.role, status: newUser.status, active: newUser.active },
      }));

      res.status(201).json({ ok: true, user: UserModel.toPublic(newUser) });
    } catch (err) {
      if (err.code === 11000 && err.keyPattern?.username) return res.status(409).json({ error: "Username is already taken." });
      res.status(err.status || 503).json({ error: "Failed to provision user with its audit record." });
    }
  });

  // PATCH /api/v4/users/:id — Update role or active status of a user
  router.patch("/:id", requirePermission(PERMISSIONS.USERS_MANAGE), async (req, res) => {
    try {
      const usersCol = dbManager.getCollection("users");
      const targetId = req.params.id;
      const query = enforceTenantScope(req, { id: targetId });

      const { role, active, status, fullName } = req.body || {};
      const nextRole = role === undefined ? undefined : normalizeRole(role);
      if ((role !== undefined && !nextRole) || (active !== undefined && typeof active !== "boolean") ||
          (status !== undefined && !["ACTIVE", "SUSPENDED", "INVITED"].includes(status)) ||
          (fullName !== undefined && (typeof fullName !== "string" || !fullName.trim() || fullName.length > 200))) {
        return res.status(400).json({ error: "Invalid user update." });
      }
      const updateData = { updatedAt: new Date().toISOString() };

      if (nextRole) updateData.role = nextRole;
      if (active !== undefined) updateData.active = active;
      if (status !== undefined) updateData.status = status;
      if (fullName !== undefined) updateData.fullName = fullName.trim();

      const result = await commit(async session => {
        const current = await usersCol.findOne(query, { session });
        if (!current) return false;
        await usersCol.updateOne(query, { $set: updateData }, { session });
        return { current, updated: { ...current, ...updateData } };
      }, ({ current, updated }) => ({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "USER_UPDATED",
        entityType: "USER",
        entityId: targetId,
        metadata: {
          priorRole: normalizeRole(current.role), newRole: normalizeRole(updated.role), status: updated.status, active: updated.active,
        },
      }));

      if (!result) return res.status(404).json({ error: "User not found in current firm." });
      res.json({ ok: true, user: UserModel.toPublic(result.updated) });
    } catch (err) {
      res.status(err.status || 503).json({ error: "Failed to update user with its audit record." });
    }
  });

  return router;
}

module.exports = { createUserRouter };
