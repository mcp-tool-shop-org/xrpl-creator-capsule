/**
 * F-10b68454 (frontend half): commands.rs's engine_call spawns a bridge-
 * worker child process per call with nothing tying its lifetime to the
 * app window — closing the window used to leave an in-flight worker
 * running invisibly in the background. lib.rs's on_window_event handler
 * now blocks a close (api.prevent_close()) when a call is believed to
 * be in flight and emits "bridge-worker-close-warning" instead of
 * killing anything outright — the DESIGN HAZARD being guarded against
 * is that a mid-mint worker may have already submitted an irreversible
 * XRPL transaction, so a blind kill could destroy the in-flight receipt
 * write, which is worse than the current invisible-but-recoverable
 * status quo (the mint reconcile path — see release.tsx's
 * reconcileReceipt(), F-15fcdca0 — can still find that receipt after a
 * restart, exactly because it made it to disk).
 *
 * This component is the frontend side of that flow: it listens for the
 * warning event for the lifetime of the app (mounted once, near the
 * root — see App.tsx) and shows a confirm dialog when it fires.
 *   - "Wait": just dismisses the dialog. The window was never actually
 *     closed (Rust already called prevent_close()), so there is nothing
 *     else to do — the user's next close attempt re-evaluates from
 *     scratch and will succeed immediately once the call has settled.
 *   - "Close Anyway": calls confirmCloseAndExit(), which kills every
 *     tracked bridge-worker process and exits the app directly.
 *
 * Reuses PanelShell's ConfirmBanner (the existing "are you sure" visual
 * vocabulary — F-040b05d3/F-bd945889) rather than inventing a new dialog
 * pattern, but rendered as a fixed-position overlay rather than inline:
 * a close can happen from ANY screen, so this cannot rely on being
 * embedded in whatever page happens to be active.
 */
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { confirmCloseAndExit } from "../bridge/engine";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function CloseWarningGate() {
  const [showWarning, setShowWarning] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const waitButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    listen("bridge-worker-close-warning", () => {
      setShowWarning(true);
    }).then((fn) => {
      if (cancelled) {
        // The component unmounted before the subscription resolved —
        // don't leak it.
        fn();
        return;
      }
      unlisten = fn;
    });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    if (!showWarning) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    waitButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setShowWarning(false);
        return;
      }

      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      );
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (!active || active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (!active || active === last || !dialog.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected && typeof prev.focus === "function") {
        prev.focus();
      }
      previousFocusRef.current = null;
    };
  }, [showWarning]);

  if (!showWarning) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(10, 10, 15, 0.72)",
        zIndex: 1000,
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: 16,
        paddingLeft: 16,
        paddingRight: 16,
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="close-warning-title"
        aria-describedby="close-warning-description"
        style={{
          width: 420,
          maxWidth: "100%",
          background: "var(--bg-warning)",
          border: "1px solid var(--warning)",
          borderRadius: 6,
          padding: "14px 16px",
          fontSize: 13,
          color: "var(--warning)",
          boxShadow: "0 12px 32px rgba(0, 0, 0, 0.55)",
        }}
      >
        <div
          id="close-warning-title"
          style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}
        >
          Operation in progress
        </div>
        <div
          id="close-warning-description"
          style={{ marginBottom: 12, lineHeight: 1.5 }}
        >
          Capsule is still communicating with the XRPL bridge — an operation (e.g. a mint) may still be in
          progress. If it already reached the network, closing now won&apos;t undo it, but you may not see the
          result recorded. Wait for it to finish, or close anyway.
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            onClick={() => {
              setShowWarning(false);
              confirmCloseAndExit().catch(() => {
                // Best-effort: if this somehow fails, there is no further
                // recovery action to offer from here — the user can still
                // use the OS window controls again, which will simply
                // re-run the same has_in_flight() check.
              });
            }}
            style={{
              background: "none",
              border: "1px solid var(--warning)",
              borderRadius: 4,
              color: "var(--warning)",
              fontSize: 12,
              padding: "4px 12px",
              minHeight: 28,
              cursor: "pointer",
            }}
          >
            Close Anyway
          </button>
          <button
            ref={waitButtonRef}
            type="button"
            onClick={() => setShowWarning(false)}
            style={{
              background: "none",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--text)",
              fontSize: 12,
              padding: "4px 12px",
              minHeight: 28,
              cursor: "pointer",
            }}
          >
            Wait
          </button>
        </div>
      </div>
    </div>
  );
}
