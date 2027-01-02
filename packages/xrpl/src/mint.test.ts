import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReleaseManifest } from "@capsule/core";
import { generateWalletPair, type WalletPair } from "./wallet.js";

const {
  mockConnect,
  mockDisconnect,
  mockSubmitAndWait,
  mockAutofill,
  mockSubmit,
  mockRequest,
  usePipelineMock,
} = vi.hoisted(() => {
  return {
    mockConnect: vi.fn(),
    mockDisconnect: vi.fn(),
    mockSubmitAndWait: vi.fn(),
    mockAutofill: vi.fn(),
    mockSubmit: vi.fn(),
    mockRequest: vi.fn(),
    usePipelineMock: { value: false },
  };
});

vi.mock("xrpl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("xrpl")>();
  return {
    ...actual,
    Client: vi.fn().mockImplementation(function () {
      const base: Record<string, unknown> = {
        connect: mockConnect,
        disconnect: mockDisconnect,
        submitAndWait: mockSubmitAndWait,
      };
      if (usePipelineMock.value) {
        base.autofill = mockAutofill;
        base.submit = mockSubmit;
        base.request = mockRequest;
      }
      return base;
    }),
  };
});

import { mintRelease, PartialMintError } from "./mint.js";

function makeManifest(
  pair: WalletPair,
  overrides?: Partial<ReleaseManifest>
): ReleaseManifest {
  return {
    schemaVersion: "1.0.0",
    title: "Midnight Frequency",
    artist: "Vex Morrow",
    editionSize: 3,
    coverCid: "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG",
    mediaCid: "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o",
    metadataEndpoint: "https://example.com/.well-known/xrpl-nft/midnight-frequency",
    license: {
      type: "custom",
      summary: "Personal license.",
      uri: "https://example.com/license",
    },
    benefit: {
      kind: "stems",
      description: "Full stem pack",
      contentPointer: "QmPK1s3pNYLi9ERiq3BDxKa4XosgWwFRQUydHUtz4YgpqB",
    },
    priceDrops: "50000000",
    transferFeePercent: 5,
    payoutPolicy: {
      treasuryAddress: pair.issuer.address,
      multiSig: false,
      terms: "Single artist.",
    },
    issuerAddress: pair.issuer.address,
    operatorAddress: pair.operator.address,
    createdAt: "2026-04-01T00:00:00Z",
    ...overrides,
  };
}

function successTx(nftId: string, hash: string) {
  return {
    result: {
      hash,
      meta: {
        TransactionResult: "tesSUCCESS",
        AffectedNodes: [
          {
            CreatedNode: {
              NewFields: { NFTokens: [{ NFToken: { NFTokenID: nftId } }] },
            },
          },
        ],
      },
    },
  };
}

function failedTx(resultCode: string) {
  return {
    result: {
      hash: "IGNORED_HASH",
      meta: { TransactionResult: resultCode },
    },
  };
}

/**
 * A mint that triggers an NFTokenPage split: the original (full) page loses
 * some pre-existing tokens to a brand-new page (CreatedNode), and the newly
 * minted token lands in that new page too. NFTokenPages sort by NFTokenID,
 * NOT by mint order, so the freshly-minted token can land anywhere in the
 * new page's array — here it is placed in the MIDDLE, with a pre-existing
 * (moved) token after it, to prove position-based extraction is wrong.
 */
function pageSplitSuccessTx(newTokenId: string, hash: string) {
  return {
    result: {
      hash,
      meta: {
        TransactionResult: "tesSUCCESS",
        AffectedNodes: [
          {
            // The original full page: 4 tokens existed before this tx;
            // 2 of them (T3, T4) moved out to the new page during the split.
            ModifiedNode: {
              PreviousFields: {
                NFTokens: [
                  { NFToken: { NFTokenID: "T1" } },
                  { NFToken: { NFTokenID: "T2" } },
                  { NFToken: { NFTokenID: "T3" } },
                  { NFToken: { NFTokenID: "T4" } },
                ],
              },
              FinalFields: {
                NFTokens: [
                  { NFToken: { NFTokenID: "T1" } },
                  { NFToken: { NFTokenID: "T2" } },
                ],
              },
            },
          },
          {
            // The new page: the 2 moved-out pre-existing tokens PLUS the
            // freshly minted token, sorted by NFTokenID — new token is NOT
            // last.
            CreatedNode: {
              NewFields: {
                NFTokens: [
                  { NFToken: { NFTokenID: "T3" } },
                  { NFToken: { NFTokenID: newTokenId } },
                  { NFToken: { NFTokenID: "T4" } },
                ],
              },
            },
          },
        ],
      },
    },
  };
}

beforeEach(() => {
  usePipelineMock.value = false;
  mockConnect.mockReset().mockResolvedValue(undefined);
  mockDisconnect.mockReset().mockResolvedValue(undefined);
  mockSubmitAndWait.mockReset();
  mockAutofill.mockReset();
  mockSubmit.mockReset();
  mockRequest.mockReset();
});

describe("mintRelease", () => {
  // F-d186739a (HIGH): a mid-run mint failure used to discard every already
  // -submitted, already-irreversible on-chain mint from iterations before
  // the failure — the caller never learned those NFTokenIDs/tx hashes
  // existed, so a naive retry would double-mint. Half 1 (the defect fix):
  // on a failure after some editions already succeeded, the thrown error
  // must carry those already-minted tokenIds/txHashes rather than losing
  // them. Half 2 (must-not-regress baseline): a fully successful run must
  // still return every tokenId/txHash exactly as before.

  it("surfaces already-minted tokenIds/txHashes via PartialMintError when a later edition fails", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 3 });

    mockSubmitAndWait
      .mockResolvedValueOnce(successTx("NFT_1", "HASH_1"))
      .mockResolvedValueOnce(successTx("NFT_2", "HASH_2"))
      .mockResolvedValueOnce(failedTx("tecNO_PERMISSION"));

    let caught: unknown;
    try {
      await mintRelease(manifest, pair, "testnet");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PartialMintError);
    const partial = caught as PartialMintError;
    expect(partial.tokenIds).toEqual(["NFT_1", "NFT_2"]);
    expect(partial.txHashes).toEqual(["HASH_1", "HASH_2"]);
    expect(partial.editionSize).toBe(3);
    // The ledger connection must still be released on failure.
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it("still returns every tokenId/txHash for a fully successful mint run", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 3 });

    mockSubmitAndWait
      .mockResolvedValueOnce(successTx("NFT_1", "HASH_1"))
      .mockResolvedValueOnce(successTx("NFT_2", "HASH_2"))
      .mockResolvedValueOnce(successTx("NFT_3", "HASH_3"));

    const result = await mintRelease(manifest, pair, "testnet");

    expect(result.tokenIds).toEqual(["NFT_1", "NFT_2", "NFT_3"]);
    expect(result.txHashes).toEqual(["HASH_1", "HASH_2", "HASH_3"]);
    expect(result.network).toBe("testnet");
  });

  it("still throws a PartialMintError (with an empty partial set) when the very first mint fails", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 2 });

    mockSubmitAndWait.mockResolvedValueOnce(failedTx("tecNO_PERMISSION"));

    let caught: unknown;
    try {
      await mintRelease(manifest, pair, "testnet");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PartialMintError);
    const partial = caught as PartialMintError;
    expect(partial.tokenIds).toEqual([]);
    expect(partial.txHashes).toEqual([]);
  });

  // F-04ff370e (HIGH): extractNFTokenId's CreatedNode branch assumed the
  // freshly-minted token is always tokens[tokens.length - 1]. NFTokenPages
  // sort by NFTokenID (not mint order), and a CreatedNode can arise from a
  // page split that redistributes several PRE-EXISTING tokens into the new
  // page alongside the new one — so the new token does not have to sort
  // last. Old code would return a stale, pre-existing token's ID here
  // instead of the real newly-minted one, silently corrupting the
  // tokenIds/txHashes pairing for that mint.
  it("extracts the freshly-minted NFTokenID from a page-split CreatedNode even when it does not sort last", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 1 });

    mockSubmitAndWait.mockResolvedValueOnce(
      pageSplitSuccessTx("NEW_NFT", "HASH_SPLIT")
    );

    const result = await mintRelease(manifest, pair, "testnet");

    expect(result.tokenIds).toEqual(["NEW_NFT"]);
    expect(result.txHashes).toEqual(["HASH_SPLIT"]);
  });

  // F-b458d21c: extractNFTokenId's FIRST branch (an existing NFTokenPage had
  // room, so the new token was inserted in place via ModifiedNode) is the
  // doc comment's stated "common case" — yet every test above only ever
  // exercises the CreatedNode branch (brand-new page / page split). Prove
  // the ModifiedNode set-difference path actually returns the newly-minted
  // token, not a pre-existing one.
  it("extracts the freshly-minted NFTokenID via the ModifiedNode branch when it lands on an existing page with room", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 1 });

    mockSubmitAndWait.mockResolvedValueOnce({
      result: {
        hash: "HASH_EXISTING_PAGE",
        meta: {
          TransactionResult: "tesSUCCESS",
          AffectedNodes: [
            {
              ModifiedNode: {
                PreviousFields: {
                  NFTokens: [
                    { NFToken: { NFTokenID: "EXISTING_1" } },
                    { NFToken: { NFTokenID: "EXISTING_2" } },
                  ],
                },
                FinalFields: {
                  NFTokens: [
                    { NFToken: { NFTokenID: "EXISTING_1" } },
                    { NFToken: { NFTokenID: "NEW_ON_EXISTING_PAGE" } },
                    { NFToken: { NFTokenID: "EXISTING_2" } },
                  ],
                },
              },
            },
          ],
        },
      },
    });

    const result = await mintRelease(manifest, pair, "testnet");

    expect(result.tokenIds).toEqual(["NEW_ON_EXISTING_PAGE"]);
    expect(result.txHashes).toEqual(["HASH_EXISTING_PAGE"]);
  });

  it("wraps an unextractable NFTokenID (no matching AffectedNodes) in a PartialMintError instead of returning a bad result", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 1 });

    mockSubmitAndWait.mockResolvedValueOnce({
      result: {
        hash: "HASH_NO_EXTRACT",
        meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] },
      },
    });

    let caught: unknown;
    try {
      await mintRelease(manifest, pair, "testnet");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PartialMintError);
    expect((caught as PartialMintError).message).toContain(
      "could not extract NFTokenID"
    );
    expect((caught as PartialMintError).tokenIds).toEqual([]);
  });
});

// F-b458d21c: percentToTransferFee and buildTokenUri are pure helpers named
// directly in the finding as untested. Both are unexported (module-private),
// so they are exercised here through mintRelease's public surface — the
// same way this suite already exercises extractNFTokenId. Both checks run
// BEFORE client.connect() in mint.ts, so a rejection proves the guard is a
// true pre-flight check (no wasted network round-trip on a doomed mint).
describe("mintRelease — percentToTransferFee boundaries", () => {
  it("still rejects transferFeePercent above 50% before any network call", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { transferFeePercent: 51 });

    await expect(mintRelease(manifest, pair, "testnet")).rejects.toThrow(
      /TransferFee must be 0.50%, got 51%/
    );
    expect(mockConnect).not.toHaveBeenCalled();
    expect(mockSubmitAndWait).not.toHaveBeenCalled();
  });

  it("still rejects a negative transferFeePercent before any network call", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { transferFeePercent: -1 });

    await expect(mintRelease(manifest, pair, "testnet")).rejects.toThrow(
      /TransferFee must be 0.50%/
    );
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("still converts the 0% and 50% boundaries to the correct XRPL TransferFee units (0 and 50000)", async () => {
    const pair = generateWalletPair();

    const zeroManifest = makeManifest(pair, {
      editionSize: 1,
      transferFeePercent: 0,
    });
    mockSubmitAndWait.mockResolvedValueOnce(successTx("NFT_ZERO", "HASH_ZERO"));
    await mintRelease(zeroManifest, pair, "testnet");
    expect(mockSubmitAndWait.mock.calls[0][0]).toMatchObject({
      TransferFee: 0,
    });

    const fiftyManifest = makeManifest(pair, {
      editionSize: 1,
      transferFeePercent: 50,
    });
    mockSubmitAndWait.mockResolvedValueOnce(
      successTx("NFT_FIFTY", "HASH_FIFTY")
    );
    await mintRelease(fiftyManifest, pair, "testnet");
    expect(mockSubmitAndWait.mock.calls[1][0]).toMatchObject({
      TransferFee: 50000,
    });
  });
});

describe("mintRelease — buildTokenUri's 256-byte limit", () => {
  it("still rejects a metadataEndpoint over 256 bytes before any network call", async () => {
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, {
      metadataEndpoint: "https://example.com/" + "x".repeat(300),
    });

    await expect(mintRelease(manifest, pair, "testnet")).rejects.toThrow(
      /256 bytes/
    );
    expect(mockConnect).not.toHaveBeenCalled();
    expect(mockSubmitAndWait).not.toHaveBeenCalled();
  });
});

describe("mintRelease — pipelined multi-edition batching ([477f5026])", () => {
  it("pipelines 10 editions across 2 autofill windows with sequential Sequence numbers", async () => {
    usePipelineMock.value = true;
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 10 });

    let nextSeq = 100;
    mockAutofill.mockImplementation(async (tx: Record<string, unknown>) => {
      const seq = nextSeq;
      nextSeq += 8;
      return {
        ...tx,
        Fee: "12",
        Sequence: seq,
        LastLedgerSequence: 5000,
      };
    });

    mockSubmit.mockResolvedValue({
      result: { engine_result: "tesSUCCESS" },
    });

    let validatedCounter = 0;
    mockRequest.mockImplementation(async (req: { command: string; transaction?: string }) => {
      if (req.command === "tx") {
        validatedCounter++;
        return {
          result: {
            hash: req.transaction,
            validated: true,
            meta: {
              TransactionResult: "tesSUCCESS",
              AffectedNodes: [
                {
                  CreatedNode: {
                    NewFields: {
                      NFTokens: [{ NFToken: { NFTokenID: `PIPE_NFT_${validatedCounter}` } }],
                    },
                  },
                },
              ],
            },
          },
        };
      }
      return { result: { ledger_current_index: 5001 } };
    });

    const result = await mintRelease(manifest, pair, "testnet");

    expect(result.tokenIds).toHaveLength(10);
    expect(result.txHashes).toHaveLength(10);
    expect(new Set(result.tokenIds).size).toBe(10);
    // 10 editions with window size 8 -> only 2 autofills instead of 10
    expect(mockAutofill).toHaveBeenCalledTimes(2);
    expect(mockSubmit).toHaveBeenCalledTimes(10);
    expect(mockSubmitAndWait).not.toHaveBeenCalled();
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it("preserves confirmed sibling editions in PartialMintError when one tx in a window fails", async () => {
    usePipelineMock.value = true;
    const pair = generateWalletPair();
    const manifest = makeManifest(pair, { editionSize: 3 });

    mockAutofill.mockImplementation(async (tx: Record<string, unknown>) => ({
      ...tx,
      Fee: "12",
      Sequence: 200,
      LastLedgerSequence: 5000,
    }));
    mockSubmit.mockResolvedValue({ result: { engine_result: "tesSUCCESS" } });

    let call = 0;
    mockRequest.mockImplementation(async (req: { command: string; transaction?: string }) => {
      if (req.command === "tx") {
        call++;
        if (call === 2) {
          return {
            result: {
              hash: req.transaction,
              validated: true,
              meta: { TransactionResult: "tecINSUFFICIENT_RESERVE" },
            },
          };
        }
        return {
          result: {
            hash: req.transaction,
            validated: true,
            meta: {
              TransactionResult: "tesSUCCESS",
              AffectedNodes: [
                {
                  CreatedNode: {
                    NewFields: { NFTokens: [{ NFToken: { NFTokenID: `OK_NFT_${call}` } }] },
                  },
                },
              ],
            },
          },
        };
      }
      return { result: { ledger_current_index: 5001 } };
    });

    let caught: unknown;
    try {
      await mintRelease(manifest, pair, "testnet");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PartialMintError);
    const partial = caught as PartialMintError;
    // Both sibling mints (#1 and #3) that landed on-ledger are preserved!
    expect(partial.tokenIds).toHaveLength(2);
    expect(partial.txHashes).toHaveLength(2);
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });
});
