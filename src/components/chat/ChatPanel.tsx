import { CloseIcon, MoreIcon, LocationIcon, AttachIcon, SendIcon } from "../icons";
import { useState } from "react";
import type { OsngPack } from "../../lib/packSession";
import { OsnLinkedProse, type OpenOsnFromChat } from "../../lib/osnTitleLinks";

interface ChatPanelProps {
  onClose?: () => void;
  onSend?: (intent: string) => Promise<void>;
  busy?: boolean;
  statusText?: string | null;
  statusIsError?: boolean;
  /** Prompt title shown in the chat body (volume / outcome framing). */
  chatTitle?: string;
  contextLabel?: string;
  placeholder?: string;
  /** When set with onOpenOsn, OSN titles in status replies become links. */
  pack?: OsngPack | null;
  onOpenOsn?: OpenOsnFromChat;
  /** Connected Git gardens available for adopt (draft packs). */
  adoptTargets?: Array<{ id: string; label: string }>;
  onAdoptToGarden?: (gardenId: string) => void | Promise<void>;
}

export function ChatPanel({
  onClose,
  onSend,
  busy,
  statusText,
  statusIsError,
  chatTitle = "",
  contextLabel = "",
  placeholder = "Express your desired outcome..",
  pack = null,
  onOpenOsn,
  adoptTargets = [],
  onAdoptToGarden,
}: ChatPanelProps) {
  const [intent, setIntent] = useState("");
  const [adoptGardenId, setAdoptGardenId] = useState(
    () => adoptTargets[0]?.id || ""
  );

  async function handleSend() {
    const text = intent.trim();
    if (!text || busy || !onSend) return;
    await onSend(text);
    setIntent("");
  }

  return (
    <div className="bg-bg-surface rounded-2xl flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-end p-4 h-[76px]">
        <div className="flex items-center gap-1">
          <button type="button" className="flex items-center justify-center size-10 text-text-muted hover:text-text-primary">
            <MoreIcon size={24} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center size-10 text-text-muted hover:text-text-primary"
          >
            <CloseIcon size={24} />
          </button>
        </div>
      </div>

      <div className="flex-1 px-6 pt-4 overflow-y-auto">
        <div className="flex items-start gap-3">
          <div className="mt-0.5">
            <svg width={21} height={21} viewBox="0 0 21 21" fill="none">
              <circle cx="10.5" cy="10.5" r="9" stroke="var(--color-text-muted)" strokeWidth="1.5" />
            </svg>
          </div>
          <div className="flex flex-col gap-2 min-w-0">
            <span className="text-text-white font-medium text-sm leading-relaxed">
              {chatTitle}
            </span>
            {statusText ? (
              statusIsError || !pack || !onOpenOsn ? (
                <pre
                  className={
                    statusIsError
                      ? "text-xs whitespace-pre-wrap font-mono leading-relaxed max-h-64 overflow-y-auto"
                      : "text-text-context text-sm whitespace-pre-wrap font-sans"
                  }
                  style={statusIsError ? { color: "#e88a8a" } : undefined}
                >
                  {statusText}
                </pre>
              ) : (
                <OsnLinkedProse
                  text={statusText}
                  pack={pack}
                  onOpenOsn={onOpenOsn}
                  className="text-text-context text-sm whitespace-pre-wrap font-sans max-h-64 overflow-y-auto"
                />
              )
            ) : null}
          </div>
        </div>
      </div>

      {adoptTargets.length > 0 && onAdoptToGarden ? (
        <div className="mx-6 mb-3 flex flex-wrap items-center gap-2">
          <select
            value={adoptGardenId || adoptTargets[0]?.id || ""}
            onChange={(e) => setAdoptGardenId(e.target.value)}
            disabled={!!busy}
            className="flex-1 min-w-[10rem] rounded-lg border border-white/10 bg-bg-primary px-2 py-1.5 text-xs text-text-primary"
          >
            {adoptTargets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!!busy || !(adoptGardenId || adoptTargets[0]?.id)}
            onClick={() =>
              void onAdoptToGarden(adoptGardenId || adoptTargets[0]!.id)
            }
            className="shrink-0 px-2.5 py-1.5 rounded-md text-xs bg-white/10 text-text-primary hover:bg-white/15 disabled:opacity-40"
            title="Write this draft pack into the selected Git garden (blocked on collisions)"
          >
            Adopt into garden
          </button>
        </div>
      ) : null}

      <div className="mx-2.5 mb-3 bg-bg-input rounded-2xl pb-0.5 px-0.5">
        {contextLabel ? (
          <div className="flex items-center gap-2 px-2.5 py-4">
            <LocationIcon size={24} className="text-text-muted" />
            <span className="text-text-context text-base">{contextLabel}</span>
          </div>
        ) : null}

        <div className="bg-bg-surface border border-border-subtle rounded-2xl overflow-hidden">
          <div className="px-6 pt-4 pb-1">
            <textarea
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              disabled={!!busy}
              placeholder={placeholder}
              rows={3}
              className="w-full resize-none bg-transparent text-text-primary text-base placeholder:text-text-placeholder outline-none"
            />
          </div>
          <div className="flex items-center justify-between p-3.5">
            <button
              type="button"
              className="flex items-center justify-center size-12 rounded-xl text-text-muted hover:text-text-primary"
            >
              <AttachIcon size={24} />
            </button>
            <button
              type="button"
              disabled={!!busy || !intent.trim()}
              onClick={() => void handleSend()}
              className="flex items-center justify-center size-12 rounded-full bg-accent-green-solid text-bg-surface disabled:opacity-40"
            >
              <SendIcon size={24} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
