import { useEffect, useState } from "react";
import { CloseIcon, CopyIcon, TergiaLogo } from "../icons";
import {
  formatBuildIdentity,
  getBuildIdentity,
} from "../../lib/buildIdentity";

interface AboutTegriaModalProps {
  open: boolean;
  onClose: () => void;
}

function IdentityRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 min-w-0">
      <span className="w-28 text-text-muted text-xs shrink-0 pt-0.5">{label}</span>
      <span className="text-text-primary text-sm break-all min-w-0">{value}</span>
    </div>
  );
}

export function AboutTegriaModal({ open, onClose }: AboutTegriaModalProps) {
  const [copied, setCopied] = useState(false);
  const identity = getBuildIdentity();

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(id);
  }, [copied]);

  if (!open) return null;

  async function copyDetails() {
    try {
      await navigator.clipboard.writeText(formatBuildIdentity(identity));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="About Tegria"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-xl bg-bg-primary border border-white/10 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-white/10">
          <div className="flex items-center gap-2 min-w-0">
            <TergiaLogo size={28} className="opacity-80 shrink-0" />
            <h2 className="text-text-primary text-base font-medium min-w-0">
              About Tegria
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            aria-label="Close About Tegria dialog"
            className="flex items-center justify-center size-10 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-surface-hover shrink-0"
          >
            <CloseIcon size={22} />
          </button>
        </div>

        <div className="px-5 py-4 flex flex-col gap-3">
          <IdentityRow label="Version" value={identity.version} />
          <IdentityRow label="Build ID" value={identity.buildId} />
          <IdentityRow label="Build number" value={identity.buildNumber} />
          <div className="pt-1 text-text-muted text-xs">Context</div>
          <IdentityRow label="Branch" value={identity.branch} />
          <IdentityRow label="Build time" value={identity.buildTime} />
          <IdentityRow label="Environment" value={identity.environment} />
        </div>

        <div className="flex items-center justify-end px-5 py-3 border-t border-white/10">
          <button
            type="button"
            onClick={() => void copyDetails()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-text-primary bg-bg-surface-hover hover:bg-white/10"
          >
            <CopyIcon size={14} />
            {copied ? "Copied" : "Copy details"}
          </button>
        </div>
      </div>
    </div>
  );
}
