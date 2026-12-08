import { describe, it, expect } from "vitest";
import { toBackupHealth } from "./mappers";
import type { WireBackupHealth } from "./wire";

describe("toBackupHealth · schedule and pool inventory", () => {
  it("maps the schedule and both pool inventories, including unavailable values", () => {
    const wire: WireBackupHealth = {
      status: "healthy",
      code: "",
      detail: "",
      newest_backup_ts: 1785600000,
      newest_backup_age_secs: 3600,
      stale_after_secs: 172800,
      backup_interval_secs: 86400,
      next_scheduled_backup_ts: 1785626100,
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
      since_ts: 1785596400,
      checked_ts: 1785603600,
    };

    expect(toBackupHealth(wire)).toEqual({
      status: "healthy",
      code: "",
      detail: "",
      newestBackupTs: 1785600000,
      newestBackupAgeSecs: 3600,
      staleAfterSecs: 172800,
      backupIntervalSecs: 86400,
      nextScheduledBackupTs: 1785626100,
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
      sinceTs: 1785596400,
      checkedTs: 1785603600,
    });
  });

  it("maps missing additions from an older server to unavailable values", () => {
    const wire: WireBackupHealth = {
      status: "unknown",
      code: "",
      detail: "the backup watchdog has not reported yet",
      stale_after_secs: 172800,
    };

    expect(toBackupHealth(wire)).toEqual({
      status: "unknown",
      code: "",
      detail: "the backup watchdog has not reported yet",
      newestBackupTs: null,
      newestBackupAgeSecs: null,
      staleAfterSecs: 172800,
      backupIntervalSecs: null,
      nextScheduledBackupTs: null,
      backupPools: null,
      sinceTs: null,
      checkedTs: null,
    });
  });
});
