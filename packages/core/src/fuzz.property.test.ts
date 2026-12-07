import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import type { ReleaseManifest } from "./manifest.js";
import type { IssuanceReceipt } from "./receipt.js";
import type { GovernancePolicy } from "./governance-policy.js";
import type { PayoutProposal } from "./payout-proposal.js";
import type { PayoutDecisionReceipt } from "./payout-decision.js";
import type { PayoutExecutionReceipt } from "./payout-execution.js";
import {
  computeManifestId,
  computeRevisionHash,
  sortKeysDeep,
  stampManifestId,
} from "./hash.js";
import { validateManifest, assertManifest } from "./validate.js";
import { resolveManifestPointers } from "./resolve.js";
import {
  validateReceipt,
  assertReceipt,
  computeReceiptHash,
  stampReceiptHash,
} from "./receipt-validate.js";
import { validateAccessPolicy } from "./access-policy-validate.js";
import { validateAccessGrant } from "./access-grant-validate.js";
import {
  validateRecoveryBundle,
  deriveRecoveryBundle,
  verifyBundleConsistency,
  computeBundleHash,
} from "./recovery-bundle-validate.js";
import {
  validateGovernancePolicy,
  validatePayoutProposal,
  validatePayoutDecision,
  validatePayoutExecution,
  stampPolicyHash,
  stampProposalHash,
  stampDecisionHash,
  stampExecutionHash,
  evaluateApprovals,
  checkProposalAgainstPolicy,
  checkDecisionAgainstProposal,
  checkExecutionAgainstDecision,
} from "./governance-validate.js";

const SEED = 20261207;

const BASE58_CHARS =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".split("");
const BASE32_LOWER_CHARS = "abcdefghijklmnopqrstuvwxyz234567".split("");
const HEX_LOWER_CHARS = "0123456789abcdef".split("");
const HEX_UPPER_CHARS = "0123456789ABCDEF".split("");
const DIGIT_CHARS = "0123456789".split("");
const SLUG_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789-".split("");

const arbXrplAddress: fc.Arbitrary<string> = fc
  .string({ unit: fc.constantFrom(...BASE58_CHARS), minLength: 24, maxLength: 34 })
  .map((body) => `r${body}`);

const arbCidV0: fc.Arbitrary<string> = fc
  .string({ unit: fc.constantFrom(...BASE58_CHARS), minLength: 44, maxLength: 44 })
  .map((body) => `Qm${body}`);

const arbCidV1: fc.Arbitrary<string> = fc
  .string({ unit: fc.constantFrom(...BASE32_LOWER_CHARS), minLength: 58, maxLength: 64 })
  .map((body) => `b${body}`);

const arbCid: fc.Arbitrary<string> = fc.oneof(arbCidV0, arbCidV1);

const arbSha256Hex: fc.Arbitrary<string> = fc.string({
  unit: fc.constantFrom(...HEX_LOWER_CHARS),
  minLength: 64,
  maxLength: 64,
});

const arbTxHash: fc.Arbitrary<string> = fc.string({
  unit: fc.constantFrom(...HEX_UPPER_CHARS),
  minLength: 64,
  maxLength: 64,
});

const arbDrops: fc.Arbitrary<string> = fc
  .bigInt({ min: 1n, max: 100_000_000_000_000_000n })
  .map((n) => n.toString());

const arbHttpsUri: fc.Arbitrary<string> = fc
  .string({ unit: fc.constantFrom(...SLUG_CHARS), minLength: 3, maxLength: 24 })
  .map((slug) => `https://capsule.example.org/releases/${slug}`);

const arbNonEmptyString: fc.Arbitrary<string> = fc
  .string({ minLength: 1, maxLength: 64 })
  .filter((s) => s.trim().length > 0);

const arbValidManifest: fc.Arbitrary<ReleaseManifest> = fc
  .record({
    title: arbNonEmptyString,
    artist: arbNonEmptyString,
    editionSize: fc.integer({ min: 1, max: 10_000 }),
    coverCid: arbCid,
    mediaCid: arbCid,
    metadataEndpoint: arbHttpsUri,
    licenseType: arbNonEmptyString,
    licenseSummary: arbNonEmptyString,
    licenseUri: arbHttpsUri,
    benefitKind: arbNonEmptyString,
    benefitDescription: arbNonEmptyString,
    benefitPointer: fc.oneof(arbCid, arbHttpsUri),
    priceDrops: arbDrops,
    transferFeePercent: fc.integer({ min: 0, max: 5000 }).map((n) => n / 100),
    treasuryAddress: arbXrplAddress,
    multiSig: fc.boolean(),
    terms: arbNonEmptyString,
    issuerAddress: arbXrplAddress,
    operatorAddress: arbXrplAddress,
  })
  .filter((r) => r.issuerAddress !== r.operatorAddress)
  .map((r) => ({
    schemaVersion: "1.0.0" as const,
    title: r.title,
    artist: r.artist,
    editionSize: r.editionSize,
    coverCid: r.coverCid,
    mediaCid: r.mediaCid,
    metadataEndpoint: r.metadataEndpoint,
    license: {
      type: r.licenseType,
      summary: r.licenseSummary,
      uri: r.licenseUri,
    },
    benefit: {
      kind: r.benefitKind,
      description: r.benefitDescription,
      contentPointer: r.benefitPointer,
    },
    priceDrops: r.priceDrops,
    transferFeePercent: r.transferFeePercent,
    payoutPolicy: {
      treasuryAddress: r.treasuryAddress,
      multiSig: r.multiSig,
      terms: r.terms,
    },
    issuerAddress: r.issuerAddress,
    operatorAddress: r.operatorAddress,
    createdAt: "2026-12-07T00:00:00Z",
  }));

describe("Property-based fuzzing: canonical hashing & sortKeysDeep", () => {
  it("sortKeysDeep is idempotent and key-order invariant on arbitrary JSON objects", () => {
    const arbSafeKey = fc
      .string({ minLength: 1, maxLength: 16 })
      .filter((k) => k !== "__proto__" && k !== "constructor" && k !== "prototype");

    fc.assert(
      fc.property(
        fc.array(fc.tuple(arbSafeKey, fc.jsonValue()), { minLength: 0, maxLength: 20 }),
        (entries) => {
          const forward: Record<string, unknown> = {};
          const reversed: Record<string, unknown> = {};
          const unique = new Map<string, unknown>(entries);
          const pairs = Array.from(unique.entries());

          for (const [k, v] of pairs) forward[k] = v;
          for (const [k, v] of [...pairs].reverse()) reversed[k] = v;

          const s1 = JSON.stringify(sortKeysDeep(forward));
          const s2 = JSON.stringify(sortKeysDeep(reversed));
          const s3 = JSON.stringify(sortKeysDeep(sortKeysDeep(forward)));

          expect(s1).toBe(s2);
          expect(s1).toBe(s3);
        }
      ),
      { seed: SEED, numRuns: 100 }
    );
  });

  it("computeManifestId and computeRevisionHash uphold determinism and identity separation", () => {
    fc.assert(
      fc.property(arbValidManifest, arbDrops, arbNonEmptyString, (manifest, newPrice, suffix) => {
        const id1 = computeManifestId(manifest);
        const id2 = computeManifestId(manifest);
        const rev1 = computeRevisionHash(manifest);
        const stamped = stampManifestId(manifest);

        expect(id1).toMatch(/^[a-f0-9]{64}$/);
        expect(rev1).toMatch(/^[a-f0-9]{64}$/);
        expect(id1).toBe(id2);
        expect(stamped.id).toBe(id1);
        // Stamping id does not alter revision hash
        expect(computeRevisionHash(stamped)).toBe(rev1);

        // Changing a non-identity field preserves manifestId while changing revisionHash
        const priceChanged: ReleaseManifest = {
          ...manifest,
          priceDrops: newPrice === manifest.priceDrops ? `${newPrice}1` : newPrice,
        };
        expect(computeManifestId(priceChanged)).toBe(id1);
        expect(computeRevisionHash(priceChanged)).not.toBe(rev1);

        // Changing an identity field changes both manifestId and revisionHash
        const titleChanged: ReleaseManifest = {
          ...manifest,
          title: `${manifest.title}-${suffix}`,
        };
        expect(computeManifestId(titleChanged)).not.toBe(id1);
        expect(computeRevisionHash(titleChanged)).not.toBe(rev1);
      }),
      { seed: SEED + 1, numRuns: 75 }
    );
  });
});

describe("Property-based fuzzing: schema validators & pointer resolution", () => {
  it("all 9 schema validators never throw on arbitrary untrusted inputs", () => {
    const validators = [
      validateManifest,
      validateReceipt,
      validateAccessPolicy,
      validateAccessGrant,
      validateRecoveryBundle,
      validateGovernancePolicy,
      validatePayoutProposal,
      validatePayoutDecision,
      validatePayoutExecution,
    ];

    fc.assert(
      fc.property(fc.anything({ maxDepth: 4 }), (input) => {
        for (const validate of validators) {
          const result = validate(input);
          expect(typeof result.valid).toBe("boolean");
          expect(Array.isArray(result.errors)).toBe(true);
          if (result.valid) {
            expect(result.errors).toHaveLength(0);
          } else {
            expect(result.errors.length).toBeGreaterThan(0);
          }
        }
      }),
      { seed: SEED + 2, numRuns: 150 }
    );
  });

  it("valid generated manifests pass schema validation and pointer resolution; out-of-bounds fields fail", () => {
    fc.assert(
      fc.property(
        arbValidManifest,
        fc.oneof(
          fc.integer({ min: -10_000, max: 0 }),
          fc.integer({ min: 10_001, max: 1_000_000 })
        ),
        fc.oneof(
          fc.double({ min: -100, max: -0.01, noNaN: true }),
          fc.double({ min: 50.01, max: 500, noNaN: true })
        ),
        (manifest, badEditionSize, badFee) => {
          expect(validateManifest(manifest).valid).toBe(true);
          expect(assertManifest(manifest)).toBe(manifest);

          const resolved = resolveManifestPointers(manifest);
          expect(resolved.passed).toBe(true);

          // Same issuer and operator must fail separation check
          const sameAccount = resolveManifestPointers({
            ...manifest,
            operatorAddress: manifest.issuerAddress,
          });
          expect(sameAccount.passed).toBe(false);

          // Schema rejects out-of-bounds editionSize, transferFeePercent, and extra keys
          expect(validateManifest({ ...manifest, editionSize: badEditionSize }).valid).toBe(false);
          expect(validateManifest({ ...manifest, transferFeePercent: badFee }).valid).toBe(false);
          expect(validateManifest({ ...manifest, unexpectedField: "injected" }).valid).toBe(false);
        }
      ),
      { seed: SEED + 3, numRuns: 75 }
    );
  });

  it("resolveManifestPointers never throws on arbitrary string fields", () => {
    fc.assert(
      fc.property(
        arbValidManifest,
        fc.string(),
        fc.string(),
        fc.string(),
        fc.string(),
        (manifest, s1, s2, s3, s4) => {
          const mutated: ReleaseManifest = {
            ...manifest,
            coverCid: s1,
            mediaCid: s2,
            metadataEndpoint: s3,
            license: { ...manifest.license, uri: s4 },
          };
          const res = resolveManifestPointers(mutated);
          expect(typeof res.passed).toBe("boolean");
          expect(res.checks.length).toBe(6);
          expect(res.passed).toBe(res.checks.every((c) => c.passed));
        }
      ),
      { seed: SEED + 4, numRuns: 100 }
    );
  });
});

describe("Property-based fuzzing: receipt & recovery bundle tamper-evidence", () => {
  it("derived recovery bundles validate cleanly and catch manifest, receipt, or bundle tampering", () => {
    fc.assert(
      fc.property(
        arbValidManifest,
        fc.array(fc.tuple(arbTxHash, arbTxHash), { minLength: 1, maxLength: 5 }),
        arbNonEmptyString,
        (manifest, tokenPairs, tamperText) => {
          const nftTokenIds = tokenPairs.map(([t]) => t);
          const mintTxHashes = tokenPairs.map(([, tx]) => tx);

          const receipt: IssuanceReceipt = stampReceiptHash({
            schemaVersion: "1.0.0",
            kind: "issuance-receipt",
            manifestId: computeManifestId(manifest),
            manifestRevisionHash: computeRevisionHash(manifest),
            network: "testnet",
            issuedAt: "2026-12-07T00:01:00Z",
            issuerAddress: manifest.issuerAddress,
            operatorAddress: manifest.operatorAddress,
            release: {
              title: manifest.title,
              artist: manifest.artist,
              editionSize: manifest.editionSize,
              transferFee: Math.round(manifest.transferFeePercent * 1000),
            },
            pointers: {
              metadataUri: manifest.metadataEndpoint,
              licenseUri: manifest.license.uri,
              coverCid: manifest.coverCid,
              mediaCid: manifest.mediaCid,
            },
            xrpl: {
              authorizedMinterVerified: true,
              mintTxHashes,
              nftTokenIds,
              tokenTaxon: 0,
              flags: 8,
              transferFee: Math.round(manifest.transferFeePercent * 1000),
            },
            storage: {
              provider: "local",
              mediaResolved: true,
              coverResolved: true,
            },
            verification: {
              manifestMatchesPointers: true,
              issuerOperatorSeparated: true,
              networkAllowed: true,
              errors: [],
              warnings: [],
            },
          });

          expect(validateReceipt(receipt).valid).toBe(true);
          expect(assertReceipt(receipt)).toBe(receipt);
          expect(computeReceiptHash(receipt)).toBe(receipt.receiptHash);

          const bundle = deriveRecoveryBundle(manifest, receipt);
          expect(validateRecoveryBundle(bundle).valid).toBe(true);
          expect(computeBundleHash(bundle)).toBe(bundle.bundleHash);
          expect(verifyBundleConsistency(bundle, manifest, receipt).valid).toBe(true);

          // Tamper bundle title without re-stamping
          const tamperedBundle = { ...bundle, title: `${bundle.title}-tampered-${tamperText}` };
          expect(verifyBundleConsistency(tamperedBundle, manifest, receipt).valid).toBe(false);

          // Tamper receipt content while preserving stale receiptHash (must NOT fail open)
          const tamperedReceipt: IssuanceReceipt = {
            ...receipt,
            storage: { ...receipt.storage, provider: `evil-${tamperText}` },
          };
          expect(verifyBundleConsistency(bundle, manifest, tamperedReceipt).valid).toBe(false);
        }
      ),
      { seed: SEED + 5, numRuns: 50 }
    );
  });
});

describe("Property-based fuzzing: governance approvals & exact BigInt amount guards", () => {
  it("evaluateApprovals enforces first-vote-wins dedup and ignores unauthorized signers", () => {
    fc.assert(
      fc.property(
        arbSha256Hex,
        arbXrplAddress,
        fc.uniqueArray(arbXrplAddress, { minLength: 2, maxLength: 6 }),
        fc.array(
          fc.record({
            signerIdx: fc.integer({ min: 0, max: 8 }),
            approved: fc.boolean(),
          }),
          { minLength: 0, maxLength: 20 }
        ),
        (manifestId, treasury, signers, rawVotes) => {
          const threshold = Math.max(1, Math.ceil(signers.length / 2));
          const policy: GovernancePolicy = stampPolicyHash({
            schemaVersion: "1.0.0",
            kind: "governance-policy",
            manifestId,
            network: "testnet",
            treasuryAddress: treasury,
            signerPolicy: {
              signers: signers.map((address, i) => ({
                address,
                role: i === 0 ? "artist" : "collaborator",
              })),
              threshold,
            },
            payoutPolicy: {
              allowedAssets: ["XRP"],
              allowPartialPayouts: false,
            },
            createdAt: "2026-12-07T00:00:00Z",
            createdBy: "fuzz-test",
          });

          const proposal: PayoutProposal = stampProposalHash({
            schemaVersion: "1.0.0",
            kind: "payout-proposal",
            manifestId,
            policyHash: policy.policyHash!,
            proposalId: "prop_fuzz",
            network: "testnet",
            treasuryAddress: treasury,
            createdAt: "2026-12-07T00:01:00Z",
            createdBy: "fuzz-test",
            memo: "Fuzz payout",
            outputs: [{ address: signers[0], amount: "1000000", asset: "XRP", role: "artist", reason: "Fuzz share" }],
          });

          expect(checkProposalAgainstPolicy(proposal, policy).valid).toBe(true);

          const approvals = rawVotes.map((v, idx) => ({
            signerAddress:
              v.signerIdx < signers.length
                ? signers[v.signerIdx]
                : `rUnauthorizedSigner${String(v.signerIdx).padStart(10, "1")}`,
            approved: v.approved,
            decidedAt: `2026-12-07T00:02:${String(idx % 60).padStart(2, "0")}Z`,
          }));

          const result = evaluateApprovals(proposal, policy, approvals);

          // Reference oracle: first vote per signer; only authorized signers count
          const authorized = new Set(signers);
          const firstVote = new Map<string, boolean>();
          let unauthorizedCount = 0;
          for (const a of approvals) {
            if (firstVote.has(a.signerAddress)) continue;
            if (!authorized.has(a.signerAddress)) {
              firstVote.set(a.signerAddress, a.approved);
              unauthorizedCount += 1;
              continue;
            }
            firstVote.set(a.signerAddress, a.approved);
          }
          const expectedApproved = [...firstVote.entries()].filter(
            ([addr, ok]) => authorized.has(addr) && ok
          ).length;
          const expectedRejected = [...firstVote.entries()].filter(
            ([addr, ok]) => authorized.has(addr) && !ok
          ).length;

          expect(result.approvedCount).toBe(expectedApproved);
          expect(result.rejectedCount).toBe(expectedRejected);
          expect(result.errors.length).toBe(unauthorizedCount);
          expect(result.thresholdMet).toBe(expectedApproved >= threshold);
          expect(result.outcome).toBe(expectedApproved >= threshold ? "approved" : "rejected");

          // Decision check must agree when built from authorized votes
          const authorizedApprovals = approvals.filter((a) => authorized.has(a.signerAddress));
          const authEval = evaluateApprovals(proposal, policy, authorizedApprovals);
          const decision: PayoutDecisionReceipt = stampDecisionHash({
            schemaVersion: "1.0.0",
            kind: "payout-decision-receipt",
            manifestId,
            policyHash: policy.policyHash!,
            proposalId: proposal.proposalId,
            proposalHash: proposal.proposalHash!,
            network: "testnet",
            treasuryAddress: treasury,
            approvals: authorizedApprovals,
            decision: {
              outcome: authEval.outcome,
              thresholdMet: authEval.thresholdMet,
              approvedCount: authEval.approvedCount,
              rejectedCount: authEval.rejectedCount,
            },
            decidedAt: "2026-12-07T00:05:00Z",
            decidedBy: "fuzz-test",
          });
          expect(checkDecisionAgainstProposal(decision, proposal, policy).valid).toBe(true);
        }
      ),
      { seed: SEED + 6, numRuns: 75 }
    );
  });

  it("checkExecutionAgainstDecision enforces exact BigInt amounts, rejects overages, and fails closed on malformed strings", () => {
    const arbIntPart = fc.bigInt({ min: 1n, max: 999_999_999_999_999_999_999n });
    const arbFracDigits = fc.string({
      unit: fc.constantFrom(...DIGIT_CHARS),
      minLength: 0,
      maxLength: 8,
    });
    const arbMalformedAmount = fc.oneof(
      fc.constant(""),
      fc.constant("NaN"),
      fc.constant("1,000,000"),
      fc.constant("-100"),
      fc.constant("1e6"),
      fc.constant("1.2.3"),
      fc.constant("100 XRP"),
      fc.string().filter((s) => !/^[0-9]+(\.[0-9]+)?$/.test(s))
    );

    fc.assert(
      fc.property(
        arbSha256Hex,
        arbXrplAddress,
        arbXrplAddress,
        arbIntPart,
        arbFracDigits,
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 0, max: 3 }),
        arbMalformedAmount,
        (manifestId, treasury, recipient, intPart, fracDigits, leadingZeros, trailingZeros, badAmount) => {
          const proposedAmount = fracDigits.length > 0 ? `${intPart}.${fracDigits}` : `${intPart}`;
          const equivalentAmount =
            fracDigits.length > 0
              ? `${"0".repeat(leadingZeros)}${intPart}.${fracDigits}${"0".repeat(trailingZeros)}`
              : trailingZeros > 0
                ? `${"0".repeat(leadingZeros)}${intPart}.${"0".repeat(trailingZeros)}`
                : `${"0".repeat(leadingZeros)}${intPart}`;
          const overAmount =
            fracDigits.length > 0 ? `${intPart + 1n}.${fracDigits}` : `${intPart + 1n}`;

          const policy: GovernancePolicy = stampPolicyHash({
            schemaVersion: "1.0.0",
            kind: "governance-policy",
            manifestId,
            network: "testnet",
            treasuryAddress: treasury,
            signerPolicy: {
              signers: [{ address: recipient, role: "artist" }],
              threshold: 1,
            },
            payoutPolicy: {
              allowedAssets: ["XRP"],
              allowPartialPayouts: false,
            },
            createdAt: "2026-12-07T00:00:00Z",
            createdBy: "fuzz-test",
          });

          const proposal: PayoutProposal = stampProposalHash({
            schemaVersion: "1.0.0",
            kind: "payout-proposal",
            manifestId,
            policyHash: policy.policyHash!,
            proposalId: "prop_amt",
            network: "testnet",
            treasuryAddress: treasury,
            createdAt: "2026-12-07T00:01:00Z",
            createdBy: "fuzz-test",
            memo: "Amount fuzz",
            outputs: [{ address: recipient, amount: proposedAmount, asset: "XRP", role: "artist", reason: "Amount fuzz" }],
          });

          const decision: PayoutDecisionReceipt = stampDecisionHash({
            schemaVersion: "1.0.0",
            kind: "payout-decision-receipt",
            manifestId,
            policyHash: policy.policyHash!,
            proposalId: proposal.proposalId,
            proposalHash: proposal.proposalHash!,
            network: "testnet",
            treasuryAddress: treasury,
            approvals: [
              { signerAddress: recipient, approved: true, decidedAt: "2026-12-07T00:02:00Z" },
            ],
            decision: { outcome: "approved", thresholdMet: true, approvedCount: 1, rejectedCount: 0 },
            decidedAt: "2026-12-07T00:02:00Z",
            decidedBy: "fuzz-test",
          });

          const makeExec = (amount: string): PayoutExecutionReceipt =>
            stampExecutionHash({
              schemaVersion: "1.0.0",
              kind: "payout-execution-receipt",
              manifestId,
              policyHash: policy.policyHash!,
              proposalId: proposal.proposalId,
              proposalHash: proposal.proposalHash!,
              decisionHash: decision.decisionHash!,
              network: "testnet",
              treasuryAddress: treasury,
              executedAt: "2026-12-07T00:03:00Z",
              executedBy: "fuzz-test",
              xrpl: { txHashes: ["A".repeat(64)] },
              executedOutputs: [{ address: recipient, amount, asset: "XRP", role: "artist", reason: "Amount fuzz" }],
              verification: { matchesApprovedProposal: true, errors: [], warnings: [] },
            });

          // Equivalent decimal formatting must pass exact BigInt comparison
          expect(
            checkExecutionAgainstDecision(makeExec(equivalentAmount), decision, proposal, policy)
              .valid
          ).toBe(true);

          // Even +1 overage above 2^53 must be caught
          expect(
            checkExecutionAgainstDecision(makeExec(overAmount), decision, proposal, policy).valid
          ).toBe(false);

          // Malformed amount strings must fail closed
          expect(
            checkExecutionAgainstDecision(makeExec(badAmount), decision, proposal, policy).valid
          ).toBe(false);
        }
      ),
      { seed: SEED + 7, numRuns: 75 }
    );
  });
});
