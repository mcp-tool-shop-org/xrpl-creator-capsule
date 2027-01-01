import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Sidebar } from "./Sidebar";
import { StudioSidebar } from "./studio/StudioSidebar";
import { CreateReleasePage } from "./studio/CreateReleasePage";
import { CollectorBenefitPage } from "./studio/CollectorBenefitPage";
import { ReviewPage } from "./studio/ReviewPage";
import { TestAccessPage } from "./studio/TestAccessPage";
import { AccessPanel } from "./panels/AccessPanel";
import { RecoveryPanel } from "./panels/RecoveryPanel";
import * as releaseModule from "../state/release";
import * as studioModule from "../state/studio";
import { MANIFEST, RECEIPT, ACCESS_POLICY, RECOVER_RESULT } from "../__test__/fixtures";

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseCssVars(css: string, blockPattern: RegExp): Record<string, string> {
  const match = css.match(blockPattern);
  if (!match) return {};
  const vars: Record<string, string> = {};
  for (const m of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

describe("WCAG 2.2 AA theme contrast and focus styles", () => {
  const appCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
  const starlightCss = readFileSync(resolve(process.cwd(), "../site/src/styles/starlight-custom.css"), "utf8");

  it("desktop app theme tokens meet WCAG 2.2 AA contrast ratios and define :focus-visible styles", () => {
    const vars = parseCssVars(appCss, /:root\s*\{([\s\S]*?)\}/);

    // Primary button white text on --accent-bg >= 4.5:1
    expect(contrastRatio("#ffffff", vars["--accent-bg"])).toBeGreaterThanOrEqual(4.5);

    // Dimmed and muted text on panel and hover surfaces >= 4.5:1
    expect(contrastRatio(vars["--text-dim"], vars["--bg-panel"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(vars["--text-dim"], vars["--bg-panel-hover"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(vars["--text-muted"], vars["--bg-panel-hover"])).toBeGreaterThanOrEqual(4.5);

    // Form borders >= 3.0:1 on panel and hover surfaces
    expect(contrastRatio(vars["--border"], vars["--bg-panel"])).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(vars["--border"], vars["--bg-panel-hover"])).toBeGreaterThanOrEqual(3.0);

    // Focus indicator >= 3.0:1
    expect(contrastRatio(vars["--accent"], vars["--bg-panel"])).toBeGreaterThanOrEqual(3.0);
    expect(appCss).toMatch(/:focus-visible/);
  });

  it("Starlight light mode overrides meet WCAG 2.2 AA contrast on white backgrounds", () => {
    const lightVars = parseCssVars(starlightCss, /:root\[data-theme=['"]light['"]\]\s*\{([\s\S]*?)\}/);
    expect(lightVars["--sl-color-accent"]).toBeTruthy();
    expect(lightVars["--sl-color-accent-high"]).toBeTruthy();
    expect(lightVars["--sl-color-accent-low"]).toBeTruthy();

    expect(contrastRatio(lightVars["--sl-color-accent"], "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars["--sl-color-accent-high"], "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars["--sl-color-accent-high"], lightVars["--sl-color-accent-low"])).toBeGreaterThanOrEqual(4.5);
  });
});

describe("Sidebar navigation accessibility", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Sidebar marks the active panel with aria-current='page'", () => {
    vi.spyOn(releaseModule, "useRelease").mockReturnValue({
      manifest: { data: null },
      mint: { receipt: null },
      network: "testnet",
    } as unknown as ReturnType<typeof releaseModule.useRelease>);

    render(<Sidebar activePanel="mint" onSelect={vi.fn()} />);

    expect(screen.getByRole("navigation", { name: /advanced panels/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /mint/i })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: /manifest/i })).not.toHaveAttribute("aria-current");
  });

  it("StudioSidebar marks active step with aria-current='page' and disables locked steps", () => {
    vi.spyOn(releaseModule, "useRelease").mockReturnValue({
      mint: { receipt: null },
      network: "testnet",
      resetAll: vi.fn(),
    } as unknown as ReturnType<typeof releaseModule.useRelease>);
    vi.spyOn(studioModule, "useStudio").mockReturnValue({
      draft: { title: "", artist: "" },
      activeStep: "create",
      setActiveStep: vi.fn(),
      canProceedToBenefit: false,
      canProceedToReview: false,
      resetDraft: vi.fn(),
    } as unknown as ReturnType<typeof studioModule.useStudio>);

    render(<StudioSidebar onSwitchToAdvanced={vi.fn()} />);

    expect(screen.getByRole("navigation", { name: /studio workflow/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Release" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: /collector access/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /publish/i })).toBeDisabled();
  });
});

describe("Programmatic form labels across Studio and Advanced panels", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("CreateReleasePage associates labels with inputs and labels collaborator rows", () => {
    const updateDraft = vi.fn();
    vi.spyOn(studioModule, "useStudio").mockReturnValue({
      draft: {
        title: "Test Album",
        artist: "Test Artist",
        description: "",
        editionSize: 1,
        coverArtPath: null,
        mediaFilePath: null,
        collaborators: [{ name: "Alex", role: "producer", address: "rAlex", splitPercent: 20 }],
        treasuryAddress: "",
        draftPath: null,
      },
      updateDraft,
      pickCoverArt: vi.fn(),
      pickMediaFile: vi.fn(),
      addCollaborator: vi.fn(),
      updateCollaborator: vi.fn(),
      removeCollaborator: vi.fn(),
      saveDraft: vi.fn(),
      loadDraft: vi.fn(),
      draftLoadError: null,
      pendingDraftLoad: null,
      confirmLoadDraft: vi.fn(),
      cancelLoadDraft: vi.fn(),
      canProceedToBenefit: true,
      setActiveStep: vi.fn(),
    } as unknown as ReturnType<typeof studioModule.useStudio>);

    render(<CreateReleasePage />);

    expect(screen.getByLabelText(/release title/i)).toHaveValue("Test Album");
    expect(screen.getByLabelText(/artist name/i)).toHaveValue("Test Artist");
    expect(screen.getByLabelText(/description/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/how many editions/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/treasury address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/collaborator 1 name/i)).toHaveValue("Alex");
    expect(screen.getByLabelText(/collaborator 1 role/i)).toHaveValue("producer");
    expect(screen.getByLabelText(/collaborator 1 wallet address/i)).toHaveValue("rAlex");
    expect(screen.getByLabelText(/collaborator 1 split percentage/i)).toHaveValue(20);
    const removeBtn = screen.getByRole("button", { name: /remove collaborator 1/i });
    expect(parseInt(removeBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
  });

  it("CollectorBenefitPage and ReviewPage associate labels with inputs", () => {
    vi.spyOn(studioModule, "useStudio").mockReturnValue({
      draft: {
        title: "Test Album",
        artist: "Test Artist",
        description: "",
        editionSize: 1,
        coverArtPath: null,
        mediaFilePath: null,
        benefitKind: "bonus-track",
        benefitDescription: "3 bonus tracks",
        benefitContentPath: null,
        licenseType: "personal-use",
        licenseSummary: "Personal use",
        transferFeePercent: 5,
        collaborators: [],
        treasuryAddress: "",
      },
      updateDraft: vi.fn(),
      pickBenefitContent: vi.fn(),
      canProceedToBenefit: true,
      canProceedToReview: true,
      setActiveStep: vi.fn(),
    } as unknown as ReturnType<typeof studioModule.useStudio>);

    const { unmount } = render(<CollectorBenefitPage />);
    expect(screen.getByLabelText(/describe the benefit/i)).toHaveValue("3 bonus tracks");
    expect(screen.getByRole("button", { name: /bonus track/i })).toHaveAttribute("aria-pressed", "true");
    unmount();

    render(<ReviewPage />);
    expect(screen.getByLabelText(/license terms/i)).toHaveValue("personal-use");
    expect(screen.getByLabelText(/creator royalty on resale/i)).toHaveValue(5);
  });

  it("TestAccessPage, AccessPanel, and RecoveryPanel expose labeled wallet inputs", () => {
    vi.spyOn(studioModule, "useStudio").mockReturnValue({
      draft: { benefitDescription: "Bonus" },
      setActiveStep: vi.fn(),
    } as unknown as ReturnType<typeof studioModule.useStudio>);
    vi.spyOn(releaseModule, "useRelease").mockReturnValue({
      manifest: { status: "loaded", path: "/m.json", data: MANIFEST, validation: null, resolution: null, stamp: null, error: null },
      mint: { status: "loaded", actionStatus: "done", walletsPath: null, receiptPath: "/r.json", receipt: RECEIPT, error: null },
      access: { policyStatus: "loaded", policyPath: "/p.json", policy: ACCESS_POLICY, grantStatus: "idle", grant: null, walletAddress: "", error: null },
      recovery: { status: "done", result: RECOVER_RESULT, bundlePath: "/rec.json", replayHolder: null, replayNonHolder: null, replayStatus: "idle", error: null },
      loadPolicy: vi.fn(),
      createPolicy: vi.fn(),
      setWalletAddress: vi.fn(),
      runGrantAccess: vi.fn(),
      runRecover: vi.fn(),
      runReplay: vi.fn(),
    } as unknown as ReturnType<typeof releaseModule.useRelease>);

    const r1 = render(<TestAccessPage />);
    expect(screen.getByLabelText(/wallet address to test/i)).toBeInTheDocument();
    r1.unmount();

    const r2 = render(<AccessPanel />);
    const accessInput = screen.getByLabelText(/wallet address/i);
    expect(accessInput).toBeInTheDocument();
    fireEvent.change(accessInput, { target: { value: "rHolder123" } });
    r2.unmount();

    render(<RecoveryPanel />);
    expect(screen.getByLabelText(/holder wallet \(should be granted\)/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/non-holder wallet \(should be denied\)/i)).toBeInTheDocument();
  });
});
