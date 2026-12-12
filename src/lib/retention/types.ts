/** How long things are kept, in days, on this server and on storage. null means forever (the default). */
export type RetentionPeriods = {
  backupDays: number | null;
  auditDays: number | null;
  /** On storage (Settings → Data storage), when backups or the audit log are kept there. */
  storageBackupDays: number | null;
  storageAuditDays: number | null;
};

export type RetentionSettings = RetentionPeriods & {
  /** The last clean-up and what it removed. */
  lastRun: ({ at: string } & RetentionCounts) | null;
};

export type RetentionCounts = {
  backups: number;
  audit: number;
  storageBackups: number;
  storageAudit: number;
};

/** The choices offered in the page. */
export const RETENTION_CHOICES: { days: number | null; label: string }[] = [
  { days: null, label: "Forever" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 182, label: "6 months" },
  { days: 365, label: "1 year" },
  { days: 730, label: "2 years" },
  { days: 1095, label: "3 years" },
  { days: 1825, label: "5 years" },
  { days: 2555, label: "7 years" },
];

export function retentionLabel(days: number | null): string {
  return RETENTION_CHOICES.find((choice) => choice.days === days)?.label ?? `${days} days`;
}
