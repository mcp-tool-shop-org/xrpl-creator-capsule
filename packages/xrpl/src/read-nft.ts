import { Client } from "xrpl";
import type { NetworkId } from "./network.js";
import { getNetwork } from "./network.js";
import { fetchAllAccountNfts, type AccountNftEntry } from "./account-nfts.js";

export interface NftInfo {
  nftTokenId: string;
  issuer: string;
  uri: string;
  flags: number;
  transferFee: number;
  taxon: number;
}

/**
 * Thrown by readNftFromLedger when the ledger read fails for a reason
 * OTHER than the queried account simply not existing (actNotFound, which
 * resolves to `null` instead — see readNftFromLedger). Distinguishes a real
 * transport/ledger problem from an ordinary "no such NFT here" result, so
 * callers (verify-release.ts, recover-release.ts — which call this
 * per-edition in a loop) can tell a genuine outage apart from a normal
 * not-found instead of both looking like the same unidentified exception.
 */
export class LedgerReadError extends Error {
  readonly ownerOrIssuer: string;
  readonly nftTokenId: string;

  constructor(
    message: string,
    info: { ownerOrIssuer: string; nftTokenId: string },
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = "LedgerReadError";
    this.ownerOrIssuer = info.ownerOrIssuer;
    this.nftTokenId = info.nftTokenId;
  }
}

/**
 * Batch-read NFT details from the ledger across one or more candidate accounts
 * (e.g. operator then issuer) using a SINGLE WebSocket connection and at most
 * ONE `account_nfts` scan per account — eliminating the O(N * M) N+1 network
 * waterfall in multi-edition release verification and recovery.
 */
export async function readNftsFromLedger(
  accounts: string[],
  nftTokenIds: string[],
  network: NetworkId
): Promise<Map<string, NftInfo>> {
  const found = new Map<string, NftInfo>();
  const wanted = new Set(nftTokenIds);
  if (wanted.size === 0 || accounts.length === 0) {
    return found;
  }

  const uniqueAccounts = [...new Set(accounts)];
  const config = getNetwork(network);
  const client = new Client(config.url);

  try {
    await client.connect();

    for (const account of uniqueAccounts) {
      if (found.size === wanted.size) break;

      let nfts: AccountNftEntry[];
      try {
        nfts = await fetchAllAccountNfts(client, account);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("actNotFound")) {
          continue;
        }
        throw new LedgerReadError(
          `Ledger query failed while scanning NFTs for ${account}: ${message}`,
          { ownerOrIssuer: account, nftTokenId: [...wanted][0] ?? "" },
          { cause: err }
        );
      }

      for (const entry of nfts) {
        if (wanted.has(entry.NFTokenID) && !found.has(entry.NFTokenID)) {
          found.set(entry.NFTokenID, {
            nftTokenId: entry.NFTokenID,
            issuer: entry.Issuer,
            uri: entry.URI,
            flags: entry.Flags,
            transferFee: entry.TransferFee,
            taxon: entry.NFTokenTaxon,
          });
        }
      }
    }

    return found;
  } finally {
    await client.disconnect();
  }
}

/**
 * Read NFT details from the ledger for a given account and token ID.
 */
export async function readNftFromLedger(
  ownerOrIssuer: string,
  nftTokenId: string,
  network: NetworkId
): Promise<NftInfo | null> {
  const map = await readNftsFromLedger([ownerOrIssuer], [nftTokenId], network);
  return map.get(nftTokenId) ?? null;
}
