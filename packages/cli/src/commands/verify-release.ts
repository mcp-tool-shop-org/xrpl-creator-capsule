import {
  assertManifest,
  assertReceipt,
  computeManifestId,
  computeRevisionHash,
  computeReceiptHash,
  type ReleaseManifest,
  type IssuanceReceipt,
} from "@capsule/core";
import {
  verifyAuthorizedMinter,
  readNftsFromLedger,
} from "@capsule/xrpl";
import { convertStringToHex } from "xrpl";
import { readJsonFile } from "../lib/json-input.js";

export interface VerifyCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface VerifyResult {
  passed: boolean;
  checks: VerifyCheck[];
}

/**
 * Reconcile a Release Manifest + Issuance Receipt against chain state.
 *
 * This proves the full chain:
 *   manifest intent → receipt claims → ledger truth
 *
 * Produces exact mismatch reasons on failure.
 */
export async function verifyRelease(
  manifestPath: string,
  receiptPath: string
): Promise<VerifyResult> {
  const checks: VerifyCheck[] = [];

  // ── Load and validate both artifacts ─────────────────────────────

  const manifest = assertManifest(await readJsonFile(manifestPath, "manifest"));
  const receipt = assertReceipt(await readJsonFile(receiptPath, "receipt"));

  // ── Manifest identity ────────────────────────────────────────────

  const expectedId = computeManifestId(manifest);
  checks.push({
    name: "manifest-id-match",
    passed: receipt.manifestId === expectedId,
    detail:
      receipt.manifestId === expectedId
        ? `Manifest ID matches: ${expectedId.slice(0, 16)}...`
        : `Manifest ID mismatch: receipt has ${receipt.manifestId.slice(0, 16)}..., expected ${expectedId.slice(0, 16)}...`,
  });

  // ── Revision hash ────────────────────────────────────────────────

  const expectedRevision = computeRevisionHash(manifest);
  checks.push({
    name: "revision-hash-match",
    passed: receipt.manifestRevisionHash === expectedRevision,
    detail:
      receipt.manifestRevisionHash === expectedRevision
        ? `Revision hash matches: ${expectedRevision.slice(0, 16)}...`
        : `Revision hash mismatch: manifest has been modified since issuance`,
  });

  // ── Receipt integrity ────────────────────────────────────────────

  if (receipt.receiptHash) {
    const expectedReceiptHash = computeReceiptHash(receipt);
    checks.push({
      name: "receipt-integrity",
      passed: receipt.receiptHash === expectedReceiptHash,
      detail:
        receipt.receiptHash === expectedReceiptHash
          ? "Receipt hash is valid (untampered)"
          : "Receipt hash mismatch — receipt may have been tampered with",
    });
  }

  // ── Issuer/operator identity ─────────────────────────────────────

  checks.push({
    name: "issuer-match",
    passed: receipt.issuerAddress === manifest.issuerAddress,
    detail:
      receipt.issuerAddress === manifest.issuerAddress
        ? `Issuer matches: ${manifest.issuerAddress}`
        : `Issuer mismatch: receipt ${receipt.issuerAddress}, manifest ${manifest.issuerAddress}`,
  });

  checks.push({
    name: "operator-match",
    passed: receipt.operatorAddress === manifest.operatorAddress,
    detail:
      receipt.operatorAddress === manifest.operatorAddress
        ? `Operator matches: ${manifest.operatorAddress}`
        : `Operator mismatch: receipt ${receipt.operatorAddress}, manifest ${manifest.operatorAddress}`,
  });

  // ── Transfer fee ─────────────────────────────────────────────────

  const expectedFee = Math.round(manifest.transferFeePercent * 1000);
  checks.push({
    name: "transfer-fee-match",
    passed: receipt.xrpl.transferFee === expectedFee,
    detail:
      receipt.xrpl.transferFee === expectedFee
        ? `Transfer fee matches: ${expectedFee} (${manifest.transferFeePercent}%)`
        : `Transfer fee mismatch: receipt ${receipt.xrpl.transferFee}, expected ${expectedFee}`,
  });

  // ── Token count & uniqueness ─────────────────────────────────────

  const uniqueTokenIds = new Set(receipt.xrpl.nftTokenIds);
  const uniqueTxHashes = new Set(receipt.xrpl.mintTxHashes);
  const allEditionsUnique =
    uniqueTokenIds.size === receipt.xrpl.nftTokenIds.length &&
    uniqueTxHashes.size === receipt.xrpl.mintTxHashes.length;

  checks.push({
    name: "edition-count",
    passed: uniqueTokenIds.size === manifest.editionSize && allEditionsUnique,
    detail:
      uniqueTokenIds.size === manifest.editionSize && allEditionsUnique
        ? `Edition count matches: ${manifest.editionSize} unique edition(s)`
        : !allEditionsUnique
          ? `Duplicate NFTokenID or mintTxHash detected (${uniqueTokenIds.size} unique tokens, ${uniqueTxHashes.size} unique txs)`
          : `Edition count mismatch: ${uniqueTokenIds.size} minted, ${manifest.editionSize} expected`,
  });

  // ── Pointer coherence ────────────────────────────────────────────

  checks.push({
    name: "metadata-pointer",
    passed: receipt.pointers.metadataUri === manifest.metadataEndpoint,
    detail:
      receipt.pointers.metadataUri === manifest.metadataEndpoint
        ? "Metadata URI matches"
        : "Metadata URI mismatch between receipt and manifest",
  });

  checks.push({
    name: "license-pointer",
    passed: receipt.pointers.licenseUri === manifest.license.uri,
    detail:
      receipt.pointers.licenseUri === manifest.license.uri
        ? "License URI matches"
        : "License URI mismatch between receipt and manifest",
  });

  checks.push({
    name: "cover-cid",
    passed: receipt.pointers.coverCid === manifest.coverCid,
    detail:
      receipt.pointers.coverCid === manifest.coverCid
        ? "Cover CID matches"
        : "Cover CID mismatch between receipt and manifest",
  });

  checks.push({
    name: "media-cid",
    passed: receipt.pointers.mediaCid === manifest.mediaCid,
    detail:
      receipt.pointers.mediaCid === manifest.mediaCid
        ? "Media CID matches"
        : "Media CID mismatch between receipt and manifest",
  });

  // ── Chain verification (if we can reach the network) ─────────────

  try {
    // Verify authorized minter still set correctly
    const minterCheck = await verifyAuthorizedMinter(
      receipt.issuerAddress,
      receipt.operatorAddress,
      receipt.network
    );
    checks.push({
      name: "chain-minter-status",
      passed: minterCheck.verified,
      detail: minterCheck.verified
        ? "Authorized minter confirmed on ledger"
        : `Minter check failed: ${minterCheck.error}`,
    });

    // Verify EVERY unique minted edition exists on chain with correct URI
    // using a single batched ledger scan across operator and issuer accounts
    // (O(M) instead of O(N * M) per-token WebSocket scans).
    if (receipt.xrpl.nftTokenIds.length > 0) {
      const uniqueIds = [...uniqueTokenIds];
      const total = receipt.xrpl.nftTokenIds.length;
      const expectedUri = convertStringToHex(manifest.metadataEndpoint);
      const onChainById = await readNftsFromLedger(
        [receipt.operatorAddress, receipt.issuerAddress],
        uniqueIds,
        receipt.network
      );

      let existsCount = 0;
      const missingTokenIds: string[] = [];
      let uriMismatches = 0;
      let issuerMismatches = 0;
      let feeMismatches = 0;

      for (const tokenId of uniqueIds) {
        const nft = onChainById.get(tokenId);
        if (!nft) {
          missingTokenIds.push(tokenId);
          continue;
        }

        existsCount++;
        if (nft.uri !== expectedUri) uriMismatches++;
        if (nft.issuer !== receipt.issuerAddress) issuerMismatches++;
        if (nft.transferFee !== receipt.xrpl.transferFee) feeMismatches++;
      }

      const allFound = allEditionsUnique && existsCount === total;
      checks.push({
        name: "chain-nft-exists",
        passed: allFound,
        detail: allFound
          ? `${existsCount}/${total} editions confirmed on ledger`
          : `${existsCount}/${total} editions confirmed on ledger — missing: ${missingTokenIds
              .map((id) => `${id.slice(0, 16)}...`)
              .join(", ")}`,
      });
      checks.push({
        name: "chain-nft-uri",
        passed: allFound && uriMismatches === 0,
        detail:
          allFound && uriMismatches === 0
            ? "On-chain URI matches manifest metadata endpoint for all editions"
            : `${uriMismatches} of ${existsCount}/${total} confirmed editions have a URI mismatch (or an edition is missing)`,
      });
      checks.push({
        name: "chain-nft-issuer",
        passed: allFound && issuerMismatches === 0,
        detail:
          allFound && issuerMismatches === 0
            ? "On-chain issuer matches receipt for all editions"
            : `${issuerMismatches} of ${existsCount}/${total} confirmed editions have an issuer mismatch (or an edition is missing)`,
      });
      checks.push({
        name: "chain-nft-transfer-fee",
        passed: allFound && feeMismatches === 0,
        detail:
          allFound && feeMismatches === 0
            ? `On-chain transfer fee matches for all editions: ${receipt.xrpl.transferFee}`
            : `${feeMismatches} of ${existsCount}/${total} confirmed editions have a transfer fee mismatch (or an edition is missing)`,
      });
    }
  } catch (err) {
    checks.push({
      name: "chain-connectivity",
      passed: false,
      detail: `Could not connect to ${receipt.network}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const passed = checks.every((c) => c.passed);
  return { passed, checks };
}
