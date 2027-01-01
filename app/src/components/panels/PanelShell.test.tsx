/**
 * F-c1d1c21a: ErrorBanner is the single chokepoint every error path in
 * the app renders through (13 call sites across the panels and Studio
 * pages, all passing a raw `err.message`-shaped string). Rather than
 * touching every call site, ErrorBanner itself now runs the raw text
 * through humanizeError() and renders the plain-language message with a
 * collapsed "Technical details" disclosure holding the untouched raw
 * text — so every existing caller gets humanization for free, and the
 * raw text is never discarded (support bundles / power users still need
 * it verbatim).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  PanelShell,
  ActionButton,
  ErrorBanner,
  CancelBanner,
  ConfirmBanner,
  TimeoutBanner,
  ReceiptUnsavedBanner,
} from "./PanelShell";

describe("ErrorBanner", () => {
  it("renders a humanized message instead of a raw developer-facing string", () => {
    const raw =
      "Bridge returned invalid JSON: Unexpected end of JSON input. stdout: '{\"ok\":tr', stderr: ''";
    render(<ErrorBanner message={raw} />);

    // A plain-language explanation must be visible as the primary text.
    expect(screen.getByText(/try again|restart/i)).toBeInTheDocument();
    // The raw dump is preserved (see the next test) but only inside the
    // collapsed technical-details <pre>, never as the headline itself —
    // i.e. it must not be its OWN top-level text node outside <pre>.
    const pre = screen.getByText(raw);
    expect(pre.tagName.toLowerCase()).toBe("pre");
  });

  it("keeps the raw text available, verbatim, behind a collapsed technical-details disclosure", () => {
    const raw = "Failed to read C:\\x\\y.json: The system cannot find the file specified. (os error 2)";
    render(<ErrorBanner message={raw} />);

    // Not deleted — present in the DOM inside the <details> disclosure,
    // even though it is visually collapsed by default.
    expect(screen.getByText(raw)).toBeInTheDocument();
    expect(screen.getByText(/technical details/i)).toBeInTheDocument();
  });

  it("does not mangle an already plain-language, hand-authored message", () => {
    const raw = "A mint is already in progress for this release. Wait for it to finish, or use Check Status.";
    render(<ErrorBanner message={raw} />);
    expect(screen.getByText(raw)).toBeInTheDocument();
  });

  it("renders nothing extra strange for an empty string (defensive)", () => {
    render(<ErrorBanner message="" />);
    // Must not throw; some fallback text should be present.
    expect(screen.getByText(/something went wrong/i)).toBeInTheDocument();
  });
});

describe("PanelShell accessibility and theme surfaces", () => {
  it("exposes live-region semantics and valid CSS surfaces on status badge and banners", () => {
    render(
      <PanelShell title="Test Panel" status="verified">
        <ErrorBanner message="Network error" />
        <CancelBanner message="Action canceled" onRetry={vi.fn()} />
        <ConfirmBanner message="Proceed?" onConfirm={vi.fn()} onCancel={vi.fn()} />
        <TimeoutBanner message="Timed out" onRetry={vi.fn()} onReconcile={vi.fn()} />
        <ReceiptUnsavedBanner message="Unsaved receipt" onSaveAs={vi.fn()} />
      </PanelShell>
    );

    const statuses = screen.getAllByRole("status");
    expect(statuses.length).toBeGreaterThanOrEqual(3);
    const alerts = screen.getAllByRole("alert");
    expect(alerts.length).toBe(3);

    for (const el of [...statuses, ...alerts]) {
      expect(el.style.background).not.toMatch(/var\(--[^)]+\)[0-9a-fA-F]{2}/);
    }

    const saveBtn = screen.getByRole("button", { name: /save receipt as/i });
    expect(parseInt(saveBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(24);
  });

  it("uses high-contrast accent-bg token for enabled primary ActionButton", () => {
    render(
      <>
        <ActionButton label="Primary" onClick={vi.fn()} />
        <ActionButton label="Disabled Primary" onClick={vi.fn()} disabled />
      </>
    );

    const enabledBtn = screen.getByRole("button", { name: "Primary" });
    const disabledBtn = screen.getByRole("button", { name: "Disabled Primary" });
    expect(enabledBtn.style.background).toBe("var(--accent-bg)");
    expect(disabledBtn.style.background).toBe("var(--accent-dim)");
  });
});
