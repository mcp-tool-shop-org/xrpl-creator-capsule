import { Client, convertStringToHex } from "xrpl";
import type { ReleaseManifest } from "@capsule/core";
import type { WalletPair } from "./wallet.js";
import type { NetworkId } from "./network.js";
import { getNetwork, assertMainnetAllowed } from "./network.js";

export interface MintResult {
  /** NFTokenIDs of all minted editions */
  tokenIds: string[];
  /** Transaction hashes for each mint */
  txHashes: string[];
  /** Network the mint occurred on */
  network: NetworkId;
}

/**
 * Thrown when mintRelease fails partway through an edition run.
 *
 * Every edition already submitted before the failure is a real, irreversible
 * on-chain mint — losing track of it means a retry has no way to know those
 * editions exist, so it mints a fresh batch and double-mints them with no
 * receipt ever produced for the first batch. This error carries whatever
 * tokenIds/txHashes were already confirmed on-ledger so the caller can
 * record them (or reconcile against them) instead of discarding them.
 */
export class PartialMintError extends Error {
  /** NFTokenIDs successfully minted before the failure. */
  readonly tokenIds: string[];
  /** Transaction hashes for the successful mints before the failure. */
  readonly txHashes: string[];
  /** Total editions the run was attempting to mint. */
  readonly editionSize: number;

  constructor(
    message: string,
    partial: { tokenIds: string[]; txHashes: string[]; editionSize: number },
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = "PartialMintError";
    this.tokenIds = partial.tokenIds;
    this.txHashes = partial.txHashes;
    this.editionSize = partial.editionSize;
  }
}

/**
 * Build the NFT URI from the manifest's metadata endpoint.
 * XRPL URI field is max 256 bytes, hex-encoded.
 */
function buildTokenUri(manifest: ReleaseManifest): string {
  const uri = manifest.metadataEndpoint;
  if (Buffer.byteLength(uri, "utf8") > 256) {
    throw new Error(
      `Metadata endpoint exceeds 256 bytes: ${Buffer.byteLength(uri, "utf8")} bytes`
    );
  }
  return convertStringToHex(uri);
}

/**
 * Convert a transfer fee percentage (0–50) to XRPL's TransferFee field.
 * XRPL uses units of 1/100,000 (so 1% = 1000, 50% = 50000).
 */
function percentToTransferFee(percent: number): number {
  if (percent < 0 || percent > 50) {
    throw new Error(`TransferFee must be 0–50%, got ${percent}%`);
  }
  return Math.round(percent * 1000);
}

/** Maximum NFTokenMint transactions pipelined per XRPL ledger window.
 *  XRPL accounts accept up to ~8 queued transactions per ledger close, so
 *  pipelining windows of 8 cuts multi-edition mint latency & autofill RPCs
 *  by ~8x while keeping sequence tracking and PartialMintError recovery exact. */
export const MINT_PIPELINE_WINDOW = 8;

const VALIDATION_POLL_INTERVAL_MS = 1000;

interface PipelineClient extends Client {
  autofill: Client["autofill"];
  submit: Client["submit"];
  request: Client["request"];
}

function supportsPipelining(client: Client): client is PipelineClient {
  const c = client as unknown as Record<string, unknown>;
  return (
    typeof c.autofill === "function" &&
    typeof c.submit === "function" &&
    typeof c.request === "function"
  );
}

async function waitForValidatedTx(
  client: PipelineClient,
  hash: string,
  lastLedgerSequence: number
): Promise<{ hash: string; meta: unknown }> {
  for (;;) {
    try {
      const txResp = await client.request({ command: "tx", transaction: hash });
      const res = txResp.result as unknown as {
        validated?: boolean;
        meta?: unknown;
        hash?: string;
      };
      if (res.validated) {
        return { hash: res.hash ?? hash, meta: res.meta };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("txnNotFound")) {
        throw err;
      }
    }

    const ledgerResp = await client.request({ command: "ledger_current" });
    const currentIndex = (ledgerResp.result as unknown as { ledger_current_index?: number })
      .ledger_current_index;
    if (typeof currentIndex === "number" && currentIndex > lastLedgerSequence) {
      throw new Error(
        `Transaction ${hash} expired past LastLedgerSequence ${lastLedgerSequence}`
      );
    }

    await new Promise((resolve) => setTimeout(resolve, VALIDATION_POLL_INTERVAL_MS));
  }
}

/**
 * Mint all editions for a release.
 *
 * Uses the operator wallet (authorized minter) to mint on behalf of the issuer.
 * Multi-edition releases pipeline up to MINT_PIPELINE_WINDOW sequence-assigned
 * NFTokenMint transactions per ledger close (with a single autofill per window)
 * instead of awaiting each edition sequentially across separate ledger closes.
 */
export async function mintRelease(
  manifest: ReleaseManifest,
  pair: WalletPair,
  network: NetworkId,
  allowMainnetWrite: boolean = false
): Promise<MintResult> {
  assertMainnetAllowed(network, allowMainnetWrite);

  if (manifest.issuerAddress !== pair.issuer.address) {
    throw new Error(
      `Manifest issuerAddress (${manifest.issuerAddress}) does not match wallet issuer (${pair.issuer.address})`
    );
  }
  if (manifest.operatorAddress !== pair.operator.address) {
    throw new Error(
      `Manifest operatorAddress (${manifest.operatorAddress}) does not match wallet operator (${pair.operator.address})`
    );
  }

  const config = getNetwork(network);
  const client = new Client(config.url);
  const uri = buildTokenUri(manifest);
  const transferFee = percentToTransferFee(manifest.transferFeePercent);

  const tokenIds: string[] = [];
  const txHashes: string[] = [];

  try {
    await client.connect();

    // Multi-edition pipelined submission when the XRPL client supports
    // autofill + submit + tx polling (all real xrpl.Client instances).
    if (manifest.editionSize > 1 && supportsPipelining(client)) {
      let editionOffset = 0;
      while (editionOffset < manifest.editionSize) {
        const windowSize = Math.min(
          MINT_PIPELINE_WINDOW,
          manifest.editionSize - editionOffset
        );
        try {
          const baseTx = {
            TransactionType: "NFTokenMint" as const,
            Account: pair.operator.address,
            Issuer: pair.issuer.address,
            URI: uri,
            Flags: 0x00000008,
            TransferFee: transferFee,
            NFTokenTaxon: 0,
          };
          const prepared = (await client.autofill(baseTx)) as typeof baseTx & {
            Sequence?: number;
            LastLedgerSequence?: number;
            Fee?: string;
          };
          const baseSequence = prepared.Sequence;
          const baseLastLedger =
            (prepared.LastLedgerSequence ?? 0) + Math.max(20, windowSize * 2);
          if (typeof baseSequence !== "number") {
            throw new Error("autofill did not return a numeric Sequence");
          }

          // Sign the whole window locally with sequential Sequence numbers
          const signedWindow = Array.from({ length: windowSize }, (_, idx) => {
            const txObj = {
              ...prepared,
              Sequence: baseSequence + idx,
              LastLedgerSequence: baseLastLedger,
            };
            return {
              editionIndex: editionOffset + idx,
              signed: pair.operator.sign(txObj),
            };
          });

          // Submit all transactions in this window concurrently
          const submitResults = await Promise.all(
            signedWindow.map(async (item) => {
              const resp = await client.submit(item.signed.tx_blob);
              const engineResult = (
                resp.result as unknown as { engine_result?: string }
              ).engine_result;
              // Allow tesSUCCESS, terQUEUED, and terPRE_SEQ (out-of-order concurrent arrival)
              if (
                engineResult &&
                engineResult !== "tesSUCCESS" &&
                engineResult !== "terQUEUED" &&
                engineResult !== "terPRE_SEQ"
              ) {
                throw new Error(
                  `Mint ${item.editionIndex + 1}/${manifest.editionSize} preliminary failure: ${engineResult}`
                );
              }
              return item;
            })
          );

          // Wait concurrently for every submitted tx in this window to validate
          const settled = await Promise.allSettled(
            submitResults.map(async (item) => {
              const validated = await waitForValidatedTx(
                client,
                item.signed.hash,
                baseLastLedger
              );
              const meta = validated.meta;
              if (typeof meta !== "object" || meta === null) {
                throw new Error(
                  `Mint ${item.editionIndex + 1}/${manifest.editionSize}: no transaction metadata`
                );
              }
              const metaObj = meta as unknown as Record<string, unknown>;
              if (metaObj.TransactionResult !== "tesSUCCESS") {
                throw new Error(
                  `Mint ${item.editionIndex + 1}/${manifest.editionSize} failed: ${metaObj.TransactionResult}`
                );
              }
              const nftId = extractNFTokenId(meta);
              if (!nftId) {
                throw new Error(
                  `Mint ${item.editionIndex + 1}/${manifest.editionSize}: could not extract NFTokenID`
                );
              }
              return { nftId, hash: validated.hash };
            })
          );

          // Record EVERY confirmed on-chain mint first so a sibling failure never discards it
          let firstFailure: unknown = null;
          for (const outcome of settled) {
            if (outcome.status === "fulfilled") {
              tokenIds.push(outcome.value.nftId);
              txHashes.push(outcome.value.hash);
            } else if (firstFailure === null) {
              firstFailure = outcome.reason;
            }
          }
          if (firstFailure !== null) {
            throw firstFailure;
          }

          editionOffset += windowSize;
        } catch (err) {
          throw new PartialMintError(
            `Mint failed at edition ${editionOffset + 1}/${manifest.editionSize} after ` +
              `${tokenIds.length} already-confirmed mint(s): ` +
              `${err instanceof Error ? err.message : String(err)}`,
            {
              tokenIds: [...tokenIds],
              txHashes: [...txHashes],
              editionSize: manifest.editionSize,
            },
            { cause: err }
          );
        }
      }

      return { tokenIds, txHashes, network };
    }

    for (let i = 0; i < manifest.editionSize; i++) {
      try {
        const tx = await client.submitAndWait(
          {
            TransactionType: "NFTokenMint",
            Account: pair.operator.address,
            Issuer: pair.issuer.address,
            URI: uri,
            // tfTransferable (0x00000008) — required for secondary sales
            Flags: 0x00000008,
            TransferFee: transferFee,
            NFTokenTaxon: 0,
          },
          { wallet: pair.operator }
        );

        const meta = tx.result.meta;
        if (typeof meta !== "object" || meta === null) {
          throw new Error(`Mint ${i + 1}/${manifest.editionSize}: no transaction metadata`);
        }

        const metaObj = meta as unknown as Record<string, unknown>;
        if (metaObj.TransactionResult !== "tesSUCCESS") {
          throw new Error(
            `Mint ${i + 1}/${manifest.editionSize} failed: ${metaObj.TransactionResult}`
          );
        }

        // Extract NFTokenID from affected nodes
        const nftId = extractNFTokenId(meta);
        if (!nftId) {
          throw new Error(`Mint ${i + 1}/${manifest.editionSize}: could not extract NFTokenID`);
        }

        tokenIds.push(nftId);
        txHashes.push(tx.result.hash);
      } catch (err) {
        // Every edition pushed into tokenIds/txHashes above is already an
        // irreversible on-chain mint. Surface it rather than letting the
        // throw below discard it — see PartialMintError doc comment.
        throw new PartialMintError(
          `Mint failed at edition ${i + 1}/${manifest.editionSize} after ` +
            `${tokenIds.length} already-confirmed mint(s): ` +
            `${err instanceof Error ? err.message : String(err)}`,
          {
            tokenIds: [...tokenIds],
            txHashes: [...txHashes],
            editionSize: manifest.editionSize,
          },
          { cause: err }
        );
      }
    }

    return { tokenIds, txHashes, network };
  } finally {
    await client.disconnect();
  }
}

/**
 * Extract the newly minted NFTokenID from transaction metadata.
 */
function extractNFTokenId(meta: unknown): string | undefined {
  const metaObj = meta as {
    AffectedNodes?: Array<{
      ModifiedNode?: { FinalFields?: { NFTokens?: Array<{ NFToken: { NFTokenID: string } }> }; PreviousFields?: { NFTokens?: Array<{ NFToken: { NFTokenID: string } }> } };
      CreatedNode?: { NewFields?: { NFTokens?: Array<{ NFToken: { NFTokenID: string } }> } };
    }>;
  };

  if (!metaObj.AffectedNodes) return undefined;

  // Check ModifiedNode first — existing NFTokenPage was updated in place.
  // This covers the common case: the page had room and the new token was
  // inserted directly, so a straight set-difference finds it.
  for (const node of metaObj.AffectedNodes) {
    if (node.ModifiedNode?.FinalFields?.NFTokens) {
      const finalTokens = new Set(
        node.ModifiedNode.FinalFields.NFTokens.map(
          (t) => t.NFToken.NFTokenID
        )
      );
      const prevTokens = new Set(
        (node.ModifiedNode.PreviousFields?.NFTokens ?? []).map(
          (t) => t.NFToken.NFTokenID
        )
      );
      for (const id of finalTokens) {
        if (!prevTokens.has(id)) return id;
      }
    }
  }

  // Check CreatedNode — a brand-new NFTokenPage was created. This happens
  // either for an account's very first NFT (new page holds exactly the one
  // new token) OR for a page split, where a full page redistributes several
  // PRE-EXISTING tokens into the new page alongside the freshly minted one.
  // NFTokenPages sort by NFTokenID (not mint order), so the new token does
  // NOT have to land last in that array — position-based extraction is
  // wrong. Mirror the ModifiedNode set-difference above instead: a
  // CreatedNode has no PreviousFields of its own (the page didn't exist
  // before), so build the set of every token already known to exist before
  // this transaction from the union of every ModifiedNode's
  // PreviousFields in this same AffectedNodes array (that union is exactly
  // the split-source page's pre-split contents when a split occurred, and
  // empty when this is a fresh first-ever page) and return whichever
  // CreatedNode token is NOT in that set.
  const previouslyExisting = new Set<string>();
  for (const node of metaObj.AffectedNodes) {
    for (const t of node.ModifiedNode?.PreviousFields?.NFTokens ?? []) {
      previouslyExisting.add(t.NFToken.NFTokenID);
    }
  }

  for (const node of metaObj.AffectedNodes) {
    if (node.CreatedNode?.NewFields?.NFTokens) {
      const tokens = node.CreatedNode.NewFields.NFTokens;
      for (const t of tokens) {
        if (!previouslyExisting.has(t.NFToken.NFTokenID)) {
          return t.NFToken.NFTokenID;
        }
      }
      // Every token in the new page was already accounted for elsewhere —
      // shouldn't happen for a genuine mint. Fall back to the old
      // last-element heuristic rather than silently returning undefined.
      if (tokens.length > 0) {
        return tokens[tokens.length - 1].NFToken.NFTokenID;
      }
    }
  }

  return undefined;
}
