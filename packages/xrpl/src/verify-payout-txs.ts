/**
 * Shared XRPL ledger verification for treasury PayoutExecutionReceipts.
 *
 * Used identically by both the CLI (`verify-payout`) and desktop bridge worker
 * (`verify_payout`) so both surfaces enforce the exact same financial-audit
 * guarantees:
 *   1. 1:1 count parity between `xrpl.txHashes` and `executedOutputs`
 *   2. Strict txHash uniqueness (prevents replaying one payment across outputs)
 *   3. On-chain validation (`validated === true`) and `tesSUCCESS`
 *   4. Payment sender (`tx_json.Account`) equals `execution.treasuryAddress`
 *   5. Recipient (`tx_json.Destination`) equals `output.address`
 *   6. `meta.delivered_amount` matches XRP drops OR issued-currency
 *      `{ currency, issuer, value }` metadata and exact amount.
 */

import { Client } from "xrpl";
import type { ExecutedPayoutOutput, PayoutExecutionReceipt } from "@capsule/core";
import { getNetwork } from "./network.js";

export interface PayoutChainCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface ChainTxLookup {
  validated: boolean;
  transactionResult?: string;
  transactionType?: string;
  account?: string;
  destination?: string;
  deliveredAmount?: string | { currency?: string; issuer?: string; value?: string };
}

const AMOUNT_FORMAT = /^[0-9]+(\.[0-9]+)?$/;

function amountsEqual(actual: string, expected: string): boolean {
  if (!AMOUNT_FORMAT.test(actual) || !AMOUNT_FORMAT.test(expected)) {
    return false;
  }
  const [aInt, aFrac = ""] = actual.split(".");
  const [eInt, eFrac = ""] = expected.split(".");
  const fracLen = Math.max(aFrac.length, eFrac.length);
  const aVal = BigInt(aInt + aFrac.padEnd(fracLen, "0"));
  const eVal = BigInt(eInt + eFrac.padEnd(fracLen, "0"));
  return aVal === eVal;
}

/**
 * Parse `output.asset` into expected currency code and optional issuer address.
 * Supports plain codes (`"USD"`, `"RLUSD"`) as well as issuer-qualified forms
 * (`"USD:rIssuer..."` or `"USD.rIssuer..."`).
 */
function parseExpectedAsset(asset: string): { currency: string; issuer?: string } {
  const colonIdx = asset.indexOf(":");
  if (colonIdx > 0) {
    return {
      currency: asset.slice(0, colonIdx),
      issuer: asset.slice(colonIdx + 1) || undefined,
    };
  }
  const dotIdx = asset.indexOf(".");
  if (dotIdx > 0) {
    return {
      currency: asset.slice(0, dotIdx),
      issuer: asset.slice(dotIdx + 1) || undefined,
    };
  }
  return { currency: asset };
}

/**
 * Verify that an on-chain validated Payment transaction matches both the
 * expected treasury sender (`Account === treasuryAddress`) and the claimed
 * payout output (`Destination`, asset currency/issuer, and exact delivered amount).
 */
export function paymentMatchesOutput(
  tx: ChainTxLookup,
  output: ExecutedPayoutOutput,
  treasuryAddress: string
): boolean {
  if (tx.transactionType !== "Payment") return false;
  if (!tx.account || tx.account !== treasuryAddress) return false;
  if (!tx.destination || tx.destination !== output.address) return false;

  const delivered = tx.deliveredAmount;
  if (delivered === undefined) return false;

  if (output.asset === "XRP") {
    return typeof delivered === "string" && amountsEqual(delivered, output.amount);
  }

  if (typeof delivered !== "object" || delivered === null) return false;
  if (typeof delivered.currency !== "string" || delivered.currency.length === 0) return false;
  if (typeof delivered.issuer !== "string" || delivered.issuer.length === 0) return false;
  if (typeof delivered.value !== "string") return false;

  const expected = parseExpectedAsset(output.asset);
  if (delivered.currency !== expected.currency) return false;
  if (expected.issuer !== undefined && delivered.issuer !== expected.issuer) {
    return false;
  }

  return amountsEqual(delivered.value, output.amount);
}

async function lookupTransaction(client: Client, hash: string): Promise<ChainTxLookup> {
  const response = await client.request({ command: "tx", transaction: hash });
  const result = response.result as unknown as {
    validated?: boolean;
    meta?:
      | string
      | {
          TransactionResult?: string;
          delivered_amount?: string | { currency?: string; issuer?: string; value?: string };
          DeliveredAmount?: string | { currency?: string; issuer?: string; value?: string };
        };
    tx_json?: {
      TransactionType?: string;
      Account?: string;
      Destination?: string;
    };
    TransactionType?: string;
    Account?: string;
    Destination?: string;
  };

  const meta =
    typeof result.meta === "object" && result.meta !== null ? result.meta : undefined;

  return {
    validated: result.validated === true,
    transactionResult: meta?.TransactionResult,
    transactionType: result.tx_json?.TransactionType ?? result.TransactionType,
    account: result.tx_json?.Account ?? result.Account,
    destination: result.tx_json?.Destination ?? result.Destination,
    deliveredAmount: meta?.delivered_amount ?? meta?.DeliveredAmount,
  };
}

const LOOKUP_CONCURRENCY = 8;

/**
 * Verify every claimed payment transaction in a PayoutExecutionReceipt against
 * the XRPL ledger over a single WebSocket connection.
 */
export async function verifyPayoutOnLedger(
  execution: PayoutExecutionReceipt
): Promise<PayoutChainCheck[]> {
  const checks: PayoutChainCheck[] = [];

  try {
    const config = getNetwork(execution.network);
    const client = new Client(config.url);

    try {
      await client.connect();

      const txHashes = execution.xrpl.txHashes;
      const outputs = execution.executedOutputs;
      const pairCount = Math.min(txHashes.length, outputs.length);

      if (txHashes.length !== outputs.length) {
        checks.push({
          name: "chain-tx-output-count",
          passed: false,
          detail:
            `${txHashes.length} tx hash(es) but ${outputs.length} executed output(s) — ` +
            `cannot pair every on-chain payment to its claimed recipient`,
        });
      }

      const uniqueHashes = new Set(txHashes);
      const hashesUnique = uniqueHashes.size === txHashes.length;
      checks.push({
        name: "chain-tx-unique",
        passed: hashesUnique,
        detail: hashesUnique
          ? `All ${txHashes.length} transaction hash(es) are unique`
          : `Duplicate transaction hash(es) detected (${uniqueHashes.size} unique of ${txHashes.length})`,
      });

      // Query each unique hash at most once with bounded concurrency
      const uniqueList = [...uniqueHashes];
      const txByHash = new Map<string, ChainTxLookup | null>();
      for (let offset = 0; offset < uniqueList.length; offset += LOOKUP_CONCURRENCY) {
        const batch = uniqueList.slice(offset, offset + LOOKUP_CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (hash) => {
            try {
              return { hash, tx: await lookupTransaction(client, hash) };
            } catch {
              return { hash, tx: null };
            }
          })
        );
        for (const item of batchResults) {
          txByHash.set(item.hash, item.tx);
        }
      }

      let validatedCount = 0;
      let successCount = 0;
      let paymentMismatches = 0;
      const unconfirmedHashes: string[] = [];

      for (let i = 0; i < pairCount; i++) {
        const hash = txHashes[i];
        const output = outputs[i];
        const txResult = txByHash.get(hash) ?? null;

        if (!txResult || !txResult.validated) {
          unconfirmedHashes.push(hash);
          continue;
        }
        validatedCount++;

        if (txResult.transactionResult !== "tesSUCCESS") {
          unconfirmedHashes.push(hash);
          continue;
        }
        successCount++;

        if (!paymentMatchesOutput(txResult, output, execution.treasuryAddress)) {
          paymentMismatches++;
        }
      }

      checks.push({
        name: "chain-tx-validated",
        passed: pairCount > 0 && unconfirmedHashes.length === 0 && validatedCount === pairCount,
        detail:
          pairCount > 0 && validatedCount === pairCount
            ? `${validatedCount}/${pairCount} transaction(s) confirmed validated on ledger`
            : `${pairCount - validatedCount} of ${pairCount} transaction(s) could not be confirmed validated ` +
              `on ledger: ${unconfirmedHashes.join(", ") || "none checked"}`,
      });

      checks.push({
        name: "chain-tx-success",
        passed: pairCount > 0 && successCount === pairCount,
        detail:
          pairCount > 0 && successCount === pairCount
            ? `${successCount}/${pairCount} transaction(s) succeeded on-ledger (tesSUCCESS)`
            : `${pairCount - successCount} of ${pairCount} transaction(s) did not confirm as tesSUCCESS`,
      });

      checks.push({
        name: "chain-tx-payment-match",
        passed:
          pairCount > 0 &&
          hashesUnique &&
          successCount === pairCount &&
          paymentMismatches === 0,
        detail:
          pairCount > 0 &&
          hashesUnique &&
          successCount === pairCount &&
          paymentMismatches === 0
            ? `On-chain sender, destination, asset, and delivered amount match all ${pairCount} claimed output(s)`
            : `${paymentMismatches} mismatch(es) between on-chain payment and claimed executedOutputs ` +
              `(or a prerequisite check above failed)`,
      });
    } finally {
      await client.disconnect();
    }
  } catch (err) {
    checks.push({
      name: "chain-connectivity",
      passed: false,
      detail: `Could not connect to ${execution.network}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  return checks;
}
