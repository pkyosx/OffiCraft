import { describe, it, expect } from "vitest";
import { toBackupHealth } from "./mappers";
import type { WireBackupHealth } from "./wire";

describe("toBackupHealth · schedule and pool inventory", () => {
  it("maps the schedule and both pool inventories, including unavailable values", () => {
    const wire: WireBackupHealth = {
      status: "healthy",
      code: "",
      detail: "",
      stale_after_secs: 43200,
      backup_interval_secs: 21600,
      next_scheduled_backup_ts: null,
      backup_pools: [
        {
          pool: "routine",
          backup_count: 3,
          oldest_backup_ts: 1785340800,
          backups: [
            {
              backup_ts: 1785600000,
              backup_type: "scheduled",
              server_git_sha: "f6f5e1c",
            },
            { backup_ts: null, backup_type: "manual", server_git_sha: null },
          ],
        },
        {
          pool: "premigration",
          backup_count: null,
          oldest_backup_ts: null,
        },
      ],
    };

    expect(toBackupHealth(wire)).toMatchObject({
      backupIntervalSecs: 21600,
      nextScheduledBackupTs: null,
      backupPools: [
        {
          pool: "routine",
          backupCount: 3,
          oldestBackupTs: 1785340800,
          backups: [
            {
              backupTs: 1785600000,
              backupType: "scheduled",
              serverGitSha: "f6f5e1c",
            },
            { backupTs: null, backupType: "manual", serverGitSha: null },
          ],
        },
        {
          pool: "premigration",
          backupCount: null,
          oldestBackupTs: null,
          backups: null,
        },
      ],
    });
  });

  it("maps missing additions from an older server to unavailable values", () => {
    const wire: WireBackupHealth = {
      status: "unknown",
      code: "",
      detail: "the backup watchdog has not reported yet",
      stale_after_secs: 43200,
    };

    expect(toBackupHealth(wire)).toMatchObject({
      backupIntervalSecs: null,
      nextScheduledBackupTs: null,
      backupPools: null,
    });
  });
});
