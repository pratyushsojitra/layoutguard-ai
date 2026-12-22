import type { Pool } from 'pg';

export interface ExpiryMailer {
  send(opts: { to: string; subject: string; text: string }): Promise<void>;
}

/**
 * Downgrades workspaces whose plan_expires_at has lapsed, disables excess pages beyond the starter limit (3)
 * without deleting them, clamps schedules to starter interval, and notifies the workspace owner.
 */
export async function downgradeExpiredWorkspaces(
  pool: Pool,
  mailer?: ExpiryMailer,
): Promise<number> {
  const res = await pool.query<{
    workspace_id: string;
    workspace_name: string;
    owner_email: string | null;
  }>(`SELECT workspace_id, workspace_name, owner_email FROM app.worker_downgrade_expired_workspaces()`);

  for (const ws of res.rows) {
    if (mailer && ws.owner_email) {
      await mailer
        .send({
          to: ws.owner_email,
          subject: `LayoutGuard AI: ${ws.workspace_name} plan expired`,
          text: `Your paid plan for "${ws.workspace_name}" has expired and was moved to Starter (3 active pages, daily schedule). Excess pages were paused (not deleted).`,
        })
        .catch(() => {});
    }
  }

  return res.rows.length;
}
