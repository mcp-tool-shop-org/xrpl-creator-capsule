import type { ReactNode } from "react";
import { humanizeError } from "../../errors/humanize";

export type Status =
  | "empty"
  | "loading"
  | "loaded"
  | "valid"
  | "invalid"
  | "resolved"
  | "minting"
  | "minted"
  | "verifying"
  | "verified"
  | "mismatch"
  | "error"
  | "canceled"
  | "timed_out"
  | "receipt_unsaved";

interface Props {
  title: string;
  status: Status;
  children: ReactNode;
}

const statusColors: Record<Status, string> = {
  empty: "var(--text-dim)",
  loading: "var(--accent)",
  loaded: "var(--accent)",
  valid: "var(--success)",
  invalid: "var(--error)",
  resolved: "var(--success)",
  minting: "var(--accent)",
  minted: "var(--success)",
  verifying: "var(--accent)",
  verified: "var(--success)",
  mismatch: "var(--error)",
  error: "var(--error)",
  canceled: "var(--warning)",
  timed_out: "var(--warning)",
  receipt_unsaved: "var(--warning)",
};

const statusLabels: Record<Status, string> = {
  empty: "No artifact",
  loading: "Loading\u2026",
  loaded: "Loaded",
  valid: "Valid",
  invalid: "Invalid",
  resolved: "Resolved",
  minting: "Minting\u2026",
  minted: "Minted",
  verifying: "Verifying\u2026",
  verified: "Verified",
  mismatch: "Mismatch",
  error: "Error",
  canceled: "Canceled",
  timed_out: "Timed Out",
  receipt_unsaved: "Minted — Save Receipt",
};

export function PanelShell({ title, status, children }: Props) {
  return (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 20,
        }}
      >
        <h2 style={{ fontSize: 18, fontWeight: 600 }}>{title}</h2>
        <span
          role="status"
          aria-live="polite"
          style={{
            fontSize: 11,
            fontWeight: 600,
            padding: "3px 10px",
            borderRadius: 4,
            background: `color-mix(in srgb, ${statusColors[status]} 15%, var(--bg-panel))`,
            color: statusColors[status],
            textTransform: "uppercase",
            letterSpacing: "0.5px",
          }}
        >
          {statusLabels[status]}
        </span>
      </div>
      {children}
    </div>
  );
}

export function ArtifactField({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 11, color: "var(--text-dim)", marginBottom: 2 }}>
        {label}
      </div>
      <div
        style={{
          fontSize: 13,
          color: value ? "var(--text)" : "var(--text-dim)",
          fontFamily: mono ? "monospace" : "inherit",
          wordBreak: "break-all",
        }}
      >
        {value || "\u2014"}
      </div>
    </div>
  );
}

export function ActionButton({
  label,
  onClick,
  variant = "primary",
  disabled = false,
}: {
  label: string;
  onClick: () => void;
  variant?: "primary" | "secondary";
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: "8px 18px",
        fontSize: 13,
        fontWeight: 600,
        border:
          variant === "primary" ? "none" : "1px solid var(--border)",
        borderRadius: 6,
        background:
          variant === "primary"
            ? disabled
              ? "var(--accent-dim)"
              : "var(--accent-bg)"
            : "transparent",
        color:
          variant === "primary" ? "#fff" : "var(--text-muted)",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.6 : 1,
        transition: "all 0.15s",
      }}
    >
      {label}
    </button>
  );
}

export function ArtifactCard({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: "var(--panel-radius)",
        padding: 16,
        marginBottom: 16,
      }}
    >
      {children}
    </div>
  );
}

/**
 * F-c1d1c21a: the single chokepoint every error path in the app renders
 * through (13 call sites, all passing a raw `err.message`-shaped
 * string). Rather than teaching each call site about humanization, the
 * translation happens HERE — every existing caller (unchanged) now gets
 * a plain-language message automatically, with the original raw text
 * preserved verbatim behind a collapsed "Technical details" disclosure
 * rather than deleted. Support bundles and power users still need the
 * real text; the point is what's shown FIRST, not what's kept.
 */
export function ErrorBanner({ message }: { message: string }) {
  const { message: humanMessage, detail } = humanizeError(message);
  // Only worth a separate disclosure when it actually adds information
  // beyond the headline — e.g. a hand-authored message that passed
  // through humanizeError() unchanged has nothing further to reveal.
  const hasExtraDetail = detail.trim().length > 0 && detail !== humanMessage;

  return (
    <div
      role="alert"
      aria-live="assertive"
      style={{
        background: "var(--bg-error)",
        border: "1px solid var(--error)",
        borderRadius: 6,
        padding: "10px 14px",
        marginBottom: 16,
        fontSize: 13,
        color: "var(--error)",
        wordBreak: "break-word",
      }}
    >
      <div>{humanMessage}</div>
      {hasExtraDetail && (
        <details style={{ marginTop: 6 }}>
          <summary
            style={{
              fontSize: 11,
              color: "var(--text-dim)",
              cursor: "pointer",
              userSelect: "none",
            }}
          >
            Technical details
          </summary>
          <pre
            style={{
              fontSize: 11,
              color: "var(--text-dim)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
              marginTop: 6,
              fontFamily: "monospace",
            }}
          >
            {detail}
          </pre>
        </details>
      )}
    </div>
  );
}

export function CancelBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        background: "var(--bg-warning)",
        border: "1px solid var(--warning)",
        borderRadius: 6,
        padding: "10px 14px",
        marginBottom: 16,
        fontSize: 13,
        color: "var(--warning)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <span>{message}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          style={{
            background: "none",
            border: "1px solid var(--warning)",
            borderRadius: 4,
            color: "var(--warning)",
            fontSize: 12,
            padding: "4px 10px",
            minHeight: 26,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          Retry
        </button>
      )}
    </div>
  );
}

/**
 * A before-the-fact confirmation gate — reuses CancelBanner/
 * TimeoutBanner's exact visual vocabulary (warning-colored box, message
 * plus a button row) rather than inventing a new dialog system, but
 * with two symmetric, caller-labeled actions instead of a single
 * implicit "Retry": this is for "are you sure" moments (F-040b05d3's
 * Load Draft overwrite guard, F-bd945889's Start a New Release), not
 * for recovering after something already happened.
 */
export function ConfirmBanner({
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
}: {
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        background: "var(--bg-warning)",
        border: "1px solid var(--warning)",
        borderRadius: 6,
        padding: "10px 14px",
        marginBottom: 16,
        fontSize: 13,
        color: "var(--warning)",
      }}
    >
      <div style={{ marginBottom: 8 }}>{message}</div>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          onClick={onConfirm}
          style={{
            background: "none",
            border: "1px solid var(--warning)",
            borderRadius: 4,
            color: "var(--warning)",
            fontSize: 12,
            padding: "4px 10px",
            minHeight: 26,
            cursor: "pointer",
          }}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          style={{
            background: "none",
            border: "1px solid var(--border)",
            borderRadius: 4,
            color: "var(--text-muted)",
            fontSize: 12,
            padding: "4px 10px",
            minHeight: 26,
            cursor: "pointer",
          }}
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}

export function TimeoutBanner({ message, onRetry, onReconcile }: {
  message: string;
  onRetry?: () => void;
  onReconcile?: () => void;
}) {
  return (
    <div
      role="alert"
      aria-live="polite"
      style={{
        background: "var(--bg-warning)",
        border: "1px solid var(--warning)",
        borderRadius: 6,
        padding: "10px 14px",
        marginBottom: 16,
        fontSize: 13,
        color: "var(--warning)",
      }}
    >
      <div style={{ marginBottom: onRetry || onReconcile ? 8 : 0 }}>{message}</div>
      {(onRetry || onReconcile) && (
        <div style={{ display: "flex", gap: 8 }}>
          {onReconcile && (
            <button
              type="button"
              onClick={onReconcile}
              style={{
                background: "none",
                border: "1px solid var(--warning)",
                borderRadius: 4,
                color: "var(--warning)",
                fontSize: 12,
                padding: "4px 10px",
                minHeight: 26,
                cursor: "pointer",
              }}
            >
              Check Status
            </button>
          )}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              style={{
                background: "none",
                border: "1px solid var(--border)",
                borderRadius: 4,
                color: "var(--text-muted)",
                fontSize: 12,
                padding: "4px 10px",
                minHeight: 26,
                cursor: "pointer",
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Shown when a mint succeeded on-chain but the receipt could not be
 * written to disk (actionStatus "receipt_unsaved" — see F-cf8b67bb).
 *
 * Deliberately reuses TimeoutBanner's warning-colored, message-plus-action
 * shape rather than inventing a new visual pattern — but with a DIFFERENT
 * action than TimeoutBanner's "Check Status" / "Retry": there is nothing
 * to check the status of (the mint is confirmed successful) and retrying
 * would dispatch a second real mint against the same release. The only
 * safe action here is saving the receipt that is already in hand.
 */
export function ReceiptUnsavedBanner({
  message,
  onSaveAs,
}: {
  message: string;
  onSaveAs: () => void;
}) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      style={{
        background: "var(--bg-warning)",
        border: "1px solid var(--warning)",
        borderRadius: 6,
        padding: "10px 14px",
        marginBottom: 16,
        fontSize: 13,
        color: "var(--warning)",
      }}
    >
      <div style={{ marginBottom: 8 }}>{message}</div>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          onClick={onSaveAs}
          style={{
            background: "none",
            border: "1px solid var(--warning)",
            borderRadius: 4,
            color: "var(--warning)",
            fontSize: 12,
            padding: "4px 10px",
            minHeight: 26,
            cursor: "pointer",
          }}
        >
          Save Receipt As…
        </button>
      </div>
    </div>
  );
}

export function CheckRow({
  name,
  passed,
  detail,
}: {
  name: string;
  passed: boolean;
  detail: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "6px 0",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <span
        style={{
          fontSize: 14,
          lineHeight: "20px",
          color: passed ? "var(--success)" : "var(--error)",
          flexShrink: 0,
        }}
      >
        {passed ? "\u2713" : "\u2717"}
      </span>
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>
          {name}
        </div>
        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{detail}</div>
      </div>
    </div>
  );
}
