import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppEnv } from '@layoutguard/config';
import { createWorkspaceSchema, memberRoleSchema } from '@layoutguard/contracts';
import { withTenant, withUser } from '@layoutguard/db';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateUuidParams } from '../middleware/security.js';

const updateWorkspaceSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    timezone: z.string().min(1).max(64).optional(),
  })
  .strict();

const updateRoleSchema = z
  .object({
    role: memberRoleSchema,
  })
  .strict();

const addMemberSchema = z
  .object({
    email: z.string().trim().email(),
    role: memberRoleSchema,
  })
  .strict();

export function createWorkspacesRouter(pool: Pool, env: AppEnv): Router {
  const router = Router();
  router.use(requireAuth(pool, env));

  router.get('/', async (req, res) => {
    const auth = req.auth!;
    const rows = await withUser(pool, auth.userId, async (client) => {
      const r = await client.query('SELECT id, name, slug, plan, timezone, role FROM app.list_my_workspaces()');
      return r.rows;
    });
    res.json({ data: rows, requestId: req.id });
  });

  router.post('/', validateBody(createWorkspaceSchema), async (req, res) => {
    const auth = req.auth!;
    const { name, slug, timezone } = req.body as {
      name: string;
      slug: string;
      timezone: string;
    };

    try {
      const id = await withUser(pool, auth.userId, async (client) => {
        const r = await client.query<{ id: string }>(
          'SELECT app.create_workspace($1, $2, $3) AS id',
          [name, slug, timezone],
        );
        return r.rows[0]?.id;
      });
      res.status(201).json({ data: { id, name, slug, timezone }, requestId: req.id });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('duplicate key') || msg.includes('workspaces_slug_key')) {
        res.status(409).json({
          error: { code: 'slug_taken', message: 'Workspace slug already exists', requestId: req.id },
        });
        return;
      }
      throw err;
    }
  });

  router.get('/:wid', validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const row = await withTenant(pool, auth.userId, wid, async (client) => {
      const r = await client.query(
        'SELECT id, name, slug, plan, timezone, monthly_ai_limit, created_at FROM app.workspaces WHERE id = $1',
        [wid],
      );
      return r.rows[0] ?? null;
    });
    if (!row) {
      res.status(404).json({
        error: { code: 'not_found', message: 'Workspace not found', requestId: req.id },
      });
      return;
    }
    res.json({ data: row, requestId: req.id });
  });

  router.patch('/:wid', validateUuidParams('wid'), validateBody(updateWorkspaceSchema), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const { name, timezone } = req.body as { name?: string; timezone?: string };

    const updated = await withTenant(pool, auth.userId, wid, async (client) => {
      const r = await client.query(
        `UPDATE app.workspaces
         SET name = COALESCE($2, name),
             timezone = COALESCE($3, timezone)
         WHERE id = $1
         RETURNING id, name, slug, plan, timezone`,
        [wid, name ?? null, timezone ?? null],
      );
      return r.rows[0] ?? null;
    });

    if (!updated) {
      res.status(404).json({
        error: { code: 'not_found', message: 'Workspace not found or insufficient role', requestId: req.id },
      });
      return;
    }
    res.json({ data: updated, requestId: req.id });
  });

  router.get('/:wid/members', validateUuidParams('wid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const rows = await withTenant(pool, auth.userId, wid, async (client) => {
      const r = await client.query(
        'SELECT workspace_id, user_id, role, created_at FROM app.workspace_members WHERE workspace_id = $1 ORDER BY created_at ASC',
        [wid],
      );
      return r.rows;
    });
    res.json({ data: rows, requestId: req.id });
  });

  router.post('/:wid/members', validateUuidParams('wid'), validateBody(addMemberSchema), async (req, res) => {
    const wid = req.params.wid ?? '';
    const auth = req.auth!;
    const { email, role } = req.body as { email: string; role: 'owner' | 'admin' | 'member' };

    try {
      const added = await withTenant(pool, auth.userId, wid, async (client) => {
        const r = await client.query<{
          user_id: string;
          email: string;
          display_name: string;
          role: 'owner' | 'admin' | 'member';
        }>(
          'SELECT user_id, email, display_name, role FROM app.add_workspace_member_by_email($1, $2, $3::app.member_role)',
          [wid, email, role],
        );
        return r.rows[0] ?? null;
      });
      res.status(201).json({ data: added, requestId: req.id });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('USER_NOT_FOUND_OR_UNVERIFIED')) {
        res.status(404).json({
          error: {
            code: 'user_not_found',
            message: 'No active verified user found with that email.',
            requestId: req.id,
          },
        });
        return;
      }
      if (msg.includes('FORBIDDEN') || msg.includes('ONLY_OWNER_CAN_ASSIGN_OWNER')) {
        res.status(403).json({
          error: { code: 'forbidden', message: msg, requestId: req.id },
        });
        return;
      }
      throw err;
    }
  });

  router.patch('/:wid/members/:uid', validateUuidParams('wid', 'uid'), validateBody(updateRoleSchema), async (req, res) => {
    const wid = req.params.wid ?? '';
    const uid = req.params.uid ?? '';
    const auth = req.auth!;
    const { role } = req.body as { role: 'owner' | 'admin' | 'member' };

    await withTenant(pool, auth.userId, wid, async (client) => {
      await client.query('SELECT app.set_member_role($1, $2, $3::app.member_role)', [wid, uid, role]);
    });
    res.json({ data: { updated: true }, requestId: req.id });
  });

  router.delete('/:wid/members/:uid', validateUuidParams('wid', 'uid'), async (req, res) => {
    const wid = req.params.wid ?? '';
    const uid = req.params.uid ?? '';
    const auth = req.auth!;

    await withTenant(pool, auth.userId, wid, async (client) => {
      await client.query('SELECT app.remove_workspace_member($1, $2)', [wid, uid]);
    });
    res.json({ data: { removed: true }, requestId: req.id });
  });

  return router;
}
