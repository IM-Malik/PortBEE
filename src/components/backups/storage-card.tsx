import { Link } from "@tanstack/react-router";
import { Archive, ArrowRight } from "lucide-react";
import { Panel } from "@/components/ui/panel";
import type { BackupsStorage } from "@/lib/backups/types";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";

/**
 * Config Backups → Backup settings: where backups are kept besides this server. That is set in
 * one place only, Settings → Data storage (with the audit log), so the two can never disagree;
 * this card says what is set there and links to it.
 */
export function StorageCard({ storage }: { storage: BackupsStorage }) {
  const canOpen = useCan("storage", "view");
  const { place, mode, verified, licensed, count } = storage;
  const kept = place && verified && licensed && mode !== "local";

  return (
    <Panel title="Copies on another server">
      <div className="flex flex-col gap-3 text-sm">
        {kept ? (
          <p className="flex items-start gap-2 text-fg">
            <Archive className="mt-0.5 size-4 shrink-0 text-up" aria-hidden="true" />
            <span>
              {mode === "both"
                ? "Every backup is kept on this server and on "
                : "Every backup is kept only on the storage (Remote): "}
              <span className="font-medium">{place}</span>.
            </span>
          </p>
        ) : place ? (
          <p className={cn("text-muted", (!verified || !licensed) && "text-idle")}>
            {!licensed
              ? `Storage is set up (${place}), but keeping backups there needs PortBee Pro or Enterprise.`
              : !verified
                ? `Storage is set up (${place}), but its test has not passed yet, so nothing is sent there.`
                : `Storage is set up (${place}), but backups are kept on this server only.`}
          </p>
        ) : count > 0 ? (
          <p className="text-muted">
            {count === 1 ? "A storage is saved" : `${count} storages are saved`}, but backups are
            kept on this server only. Choose Local + Remote or Remote for them, and which storage,
            in Data storage.
          </p>
        ) : (
          <p className="text-muted">
            Keep a copy of every backup on another server or in cloud storage: SFTP, SCP, rsync, S3,
            Azure Blob or a Windows share. The audit log can go there too, on the same storage or
            another.
          </p>
        )}
        <p className="text-xs text-muted">
          Where backups go is set in one place, Settings → Data storage, for every backup and job.
        </p>
        {canOpen ? (
          <div>
            <Link
              to="/"
              search={{ tool: "backups", settings: "retention" }}
              className="pn-btn pn-btn-secondary inline-flex h-8 items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 text-[13px] font-medium text-fg hover:bg-raised"
            >
              Open Data storage
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>
        ) : (
          <p className="text-xs text-muted">An admin can change it.</p>
        )}
      </div>
    </Panel>
  );
}
