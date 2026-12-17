// Shared helpers for BSC testnet scripts. Keys come from the environment or a
// local burn-wallet JSON file and are never printed.
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

export const RPC_URL = process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com';

export const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) });

export function loadAccount(index = 0) {
  if (process.env.BSC_TESTNET_PRIVATE_KEY) {
    return privateKeyToAccount(process.env.BSC_TESTNET_PRIVATE_KEY);
  }
  const path = process.env.BURN_WALLETS_JSON;
  if (!path) throw new Error('Set BSC_TESTNET_PRIVATE_KEY or BURN_WALLETS_JSON');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const entry = data.evm[index];
  const key = entry.privateKey || entry.private_key || entry.key;
  if (!key) throw new Error(`No private key field for evm[${index}]`);
  const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
  if (entry.address && account.address.toLowerCase() !== entry.address.toLowerCase()) {
    throw new Error(`Key/address mismatch for evm[${index}]`);
  }
  return account;
}

export function walletFor(account) {
  return createWalletClient({ account, chain: bscTestnet, transport: http(RPC_URL) });
}

export const abi = JSON.parse(
  readFileSync(new URL('../frontend/src/abi.json', import.meta.url), 'utf8'),
);
