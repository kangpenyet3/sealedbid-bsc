// End-to-end test on BSC testnet: create -> 2 sealed bids -> reveal ->
// public decrypt winner -> settle (KMS proof) -> refunds.
// Seller = burn #1, bidders = burn #2/#3 (funded with small tBNB from #1 if needed).
// Usage: BURN_WALLETS_JSON=/path/burn-wallets.json bun scripts/e2e.mjs
import { readFileSync } from 'node:fs';
import { formatEther, parseEther } from 'viem';
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { bscTestnet as fhevmBscTestnet, sepolia as fhevmSepolia } from '@fhevm/sdk/chains';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { abi, loadAccount, publicClient, walletFor } from './lib.mjs';

const deployment = JSON.parse(
  readFileSync(new URL('../frontend/src/deployment.json', import.meta.url), 'utf8'),
);
const contract = deployment.contractAddress;
if (!contract) throw new Error('deployment.json has no contractAddress — deploy first');
console.log(`Contract ${contract}`);

const seller = loadAccount(0);
const alice = loadAccount(1);
const bob = loadAccount(2);
const wallets = new Map([seller, alice, bob].map((a) => [a.address, walletFor(a)]));

async function send(account, request) {
  const hash = await wallets.get(account.address).writeContract({ account, address: contract, abi, ...request });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`  tx ${hash} status=${receipt.status} gas=${receipt.gasUsed}`);
  if (receipt.status !== 'success') throw new Error(`tx reverted: ${hash}`);
  return receipt;
}

// Fund bidders with 0.02 tBNB each from the seller if they are empty.
for (const bidder of [alice, bob]) {
  const bal = await publicClient.getBalance({ address: bidder.address });
  console.log(`${bidder.address} balance ${formatEther(bal)} tBNB`);
  if (bal < parseEther('0.015')) {
    const hash = await wallets.get(seller.address).sendTransaction({ account: seller, to: bidder.address, value: parseEther('0.02') });
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`  funded 0.02 tBNB tx ${hash}`);
  }
}

setFhevmRuntimeConfig({});
await initFhevmRuntime();
// BSC testnet has no KMSGeneration contract: verify the FHE key against
// Sepolia (same Zama testnet relayer/KMS), per @fhevm/sdk 0.14.
const fhevm = createFhevmClient({
  publicClient,
  chain: fhevmBscTestnet,
  options: {
    keyVerification: {
      chain: fhevmSepolia,
      client: createPublicClient({ chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com') }),
    },
  },
});

// Encrypt in parallel (relayer round-trips are slow), then send sequentially.
const prepared = await Promise.all([
  prepareBid(alice, '0.003'),
  prepareBid(bob, '0.004'),
]);

async function withRetry(label, fn, tries = 5) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (i >= tries) throw e;
      console.log(`  ${label} attempt ${i} failed (${e.message?.split('\n')[0]}), retrying…`);
      await new Promise((r) => setTimeout(r, 5000 * i));
    }
  }
}

async function prepareBid(bidder, amount) {
  console.log(`Encrypting bid ${amount} tBNB for ${bidder.address}`);
  const enc = await withRetry('encrypt', () => fhevm.encryptValue({
    value: { type: 'euint64', value: parseEther(amount) },
    contractAddress: contract,
    userAddress: bidder.address,
  }));
  console.log(`  encrypted for ${bidder.address}: ${enc.encryptedValue}`);
  return enc;
}

const id = await publicClient.readContract({ address: contract, abi, functionName: 'auctionCount' });
console.log(`Creating auction #${id} (240s) as seller ${seller.address}`);
await send(seller, { functionName: 'createAuction', args: ['E2E sealed auction', 240n] });
await send(alice, { functionName: 'bid', args: [id, prepared[0].encryptedValue, prepared[0].inputProof], value: parseEther('0.005') });
await send(bob, { functionName: 'bid', args: [id, prepared[1].encryptedValue, prepared[1].inputProof], value: parseEther('0.005') });

const auction = await publicClient.readContract({ address: contract, abi, functionName: 'getAuction', args: [id] });
console.log(`Auction state: title=${auction[1]} bids=${auction[3]} (amounts encrypted)`);
const waitMs = Number(auction[2]) * 1000 - Date.now() + 3000;
if (waitMs > 0) {
  console.log(`Waiting ${Math.ceil(waitMs / 1000)}s for deadline…`);
  await new Promise((r) => setTimeout(r, waitMs));
}

console.log('requestReveal…');
await send(seller, { functionName: 'requestReveal', args: [id] });

const [highestHandle, leaderHandle] = await Promise.all([
  publicClient.readContract({ address: contract, abi, functionName: 'highestBidHandle', args: [id] }),
  publicClient.readContract({ address: contract, abi, functionName: 'leaderHandle', args: [id] }),
]);
console.log(`Handles highest=${highestHandle} leader=${leaderHandle}`);
console.log('Public decrypt via Zama relayer…');
const { clearValues, checkSignaturesArgs } = await withRetry('publicDecrypt', () =>
  fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [highestHandle, leaderHandle] }),
);
console.log(`Clear values: winningBid=${clearValues[0].value} (${formatEther(BigInt(clearValues[0].value))} tBNB) winner=${clearValues[1].value}`);

console.log('settle with KMS proof…');
await send(seller, {
  functionName: 'settle',
  args: [id, checkSignaturesArgs.abiEncodedCleartexts, checkSignaturesArgs.decryptionProof],
});

for (const bidder of [alice, bob]) {
  console.log(`withdrawDeposit ${bidder.address}`);
  await send(bidder, { functionName: 'withdrawDeposit', args: [id] });
}

const final = await publicClient.readContract({ address: contract, abi, functionName: 'getAuction', args: [id] });
console.log(`FINAL settled=${final[5]} winner=${final[6]} winningBid=${formatEther(final[7])} tBNB`);
if (!final[5] || final[6].toLowerCase() !== bob.address.toLowerCase() || final[7] !== parseEther('0.004')) {
  throw new Error('E2E assertion failed');
}
console.log('E2E OK: bob won with encrypted 0.004 tBNB, alice bid never revealed.');
process.exit(0); // SDK relayer keeps handles open
