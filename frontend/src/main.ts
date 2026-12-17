// SealedBid BSC frontend — BSC testnet (chain 97) + Zama Protocol FHE.
// Bid amounts are encrypted client-side with @fhevm/sdk (euint64) and only
// the winning bid + winner are publicly decrypted after the deadline.
import {
  createPublicClient,
  createWalletClient,
  custom,
  formatEther,
  http,
  parseEther,
  type Address,
  type Hex,
} from 'viem';
import { bscTestnet as viemBscTestnet, sepolia } from 'viem/chains';
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { bscTestnet as fhevmBscTestnet, sepolia as fhevmSepolia } from '@fhevm/sdk/chains';
import abi from './abi.json' with { type: 'json' };
import deployment from './deployment.json' with { type: 'json' };

const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com';
const CONTRACT = (deployment.contractAddress || '') as Address;

const publicClient = createPublicClient({ chain: viemBscTestnet, transport: http(RPC_URL) });

let account: Address | undefined;
let walletClient: ReturnType<typeof createWalletClient> | undefined;
let fhevm: ReturnType<typeof createFhevmClient> | undefined;

const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
const status = (msg: string) => {
  document.getElementById('status')!.textContent = msg;
};

async function ensureFhevm() {
  if (!fhevm) {
    setFhevmRuntimeConfig({});
    await initFhevmRuntime();
    // BSC testnet has no KMSGeneration contract: verify the FHE key against
    // Sepolia (same Zama testnet relayer/KMS), per @fhevm/sdk 0.14.
    fhevm = createFhevmClient({
      publicClient,
      chain: fhevmBscTestnet,
      options: {
        keyVerification: {
          chain: fhevmSepolia,
          client: createPublicClient({
            chain: sepolia,
            transport: http('https://ethereum-sepolia-rpc.publicnode.com'),
          }),
        },
      },
    });
  }
  return fhevm;
}

function requireContract(): Address {
  if (!CONTRACT) throw new Error('Contract not deployed yet (deployment.json is empty).');
  return CONTRACT;
}

async function connect() {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No EVM wallet found in this browser.');
  walletClient = createWalletClient({ chain: viemBscTestnet, transport: custom(eth) });
  const [addr] = await walletClient.requestAddresses();
  account = addr;
  try {
    await walletClient.switchChain({ id: 97 });
  } catch {
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: '0x61',
          chainName: 'BNB Smart Chain Testnet',
          nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
          rpcUrls: [RPC_URL],
          blockExplorerUrls: ['https://testnet.bscscan.com'],
        },
      ],
    });
  }
  status(`Connected: ${account} on BSC testnet (chain 97). Contract: ${CONTRACT || 'not deployed yet'}`);
  await refresh();
}

async function refresh() {
  const contract = requireContract();
  const count = await publicClient.readContract({
    address: contract,
    abi,
    functionName: 'auctionCount',
  });
  const id = BigInt($('auctionId').value || '0');
  let line = `Auctions created: ${count}. `;
  if (count > 0n && id < count) {
    const a: any = await publicClient.readContract({
      address: contract,
      abi,
      functionName: 'getAuction',
      args: [id],
    });
    const [seller, title, endTime, bidCount, revealRequested, settled, winner, winningBid] = a;
    line +=
      `#${id} "${title}" seller=${seller} ends=${new Date(Number(endTime) * 1000).toISOString()} ` +
      `bids=${bidCount} reveal=${revealRequested} settled=${settled}` +
      (settled ? ` winner=${winner} winningBid=${formatEther(winningBid)} tBNB` : ' (amounts stay encrypted)');
  }
  status(line);
}

async function createAuction() {
  if (!walletClient || !account) throw new Error('Connect wallet first.');
  const title = $('title').value || 'Sealed auction';
  const duration = BigInt($('duration').value || '3600');
  const hash = await walletClient.writeContract({
    account,
    chain: viemBscTestnet,
    address: requireContract(),
    abi,
    functionName: 'createAuction',
    args: [title, duration],
  });
  status(`createAuction tx: ${hash} — waiting…`);
  await publicClient.waitForTransactionReceipt({ hash });
  await refresh();
}

async function placeBid() {
  if (!walletClient || !account) throw new Error('Connect wallet first.');
  const contract = requireContract();
  const id = BigInt($('auctionId').value || '0');
  const amountWei = parseEther($('amount').value || '0');
  const depositWei = parseEther($('deposit').value || '0');
  if (amountWei > depositWei) throw new Error('Bid must be <= escrow deposit.');
  status('Encrypting bid with @fhevm/sdk (euint64)…');
  const client = await ensureFhevm();
  const { encryptedValue, inputProof } = await client.encryptValue({
    value: { type: 'euint64', value: amountWei },
    contractAddress: contract,
    userAddress: account,
  });
  status('Bid encrypted. Sending transaction (only the deposit is public)…');
  const hash = await walletClient.writeContract({
    account,
    chain: viemBscTestnet,
    address: contract,
    abi,
    functionName: 'bid',
    args: [id, encryptedValue as Hex, inputProof as Hex],
    value: depositWei,
  });
  status(`bid tx: ${hash} — waiting…`);
  await publicClient.waitForTransactionReceipt({ hash });
  await refresh();
}

async function revealAndSettle() {
  if (!walletClient || !account) throw new Error('Connect wallet first.');
  const contract = requireContract();
  const id = BigInt($('auctionId').value || '0');
  const a: any = await publicClient.readContract({
    address: contract,
    abi,
    functionName: 'getAuction',
    args: [id],
  });
  if (!a[4]) {
    const hash = await walletClient.writeContract({
      account,
      chain: viemBscTestnet,
      address: contract,
      abi,
      functionName: 'requestReveal',
      args: [id],
    });
    status(`requestReveal tx: ${hash} — waiting…`);
    await publicClient.waitForTransactionReceipt({ hash });
  }
  const [highestHandle, leaderHandle] = await Promise.all([
    publicClient.readContract({ address: contract, abi, functionName: 'highestBidHandle', args: [id] }),
    publicClient.readContract({ address: contract, abi, functionName: 'leaderHandle', args: [id] }),
  ]);
  status('Publicly decrypting ONLY the winning bid + winner via Zama relayer…');
  const client = await ensureFhevm();
  const { clearValues, checkSignaturesArgs } = await client.decryptPublicValuesWithSignatures({
    encryptedValues: [highestHandle as Hex, leaderHandle as Hex],
  });
  const winningBid = BigInt(clearValues[0].value as any);
  const winner = String(clearValues[1].value);
  status(`Winner ${winner} with ${formatEther(winningBid)} tBNB. Settling with KMS proof…`);
  const hash = await walletClient.writeContract({
    account,
    chain: viemBscTestnet,
    address: contract,
    abi,
    functionName: 'settle',
    args: [id, checkSignaturesArgs.abiEncodedCleartexts as Hex, checkSignaturesArgs.decryptionProof as Hex],
  });
  await publicClient.waitForTransactionReceipt({ hash });
  await refresh();
}

async function withdraw() {
  if (!walletClient || !account) throw new Error('Connect wallet first.');
  const id = BigInt($('auctionId').value || '0');
  const hash = await walletClient.writeContract({
    account,
    chain: viemBscTestnet,
    address: requireContract(),
    abi,
    functionName: 'withdrawDeposit',
    args: [id],
  });
  status(`withdrawDeposit tx: ${hash} — waiting…`);
  await publicClient.waitForTransactionReceipt({ hash });
  await refresh();
}

for (const [id, fn] of [
  ['connect', connect],
  ['refresh', refresh],
  ['create', createAuction],
  ['bid', placeBid],
  ['reveal', revealAndSettle],
  ['withdraw', withdraw],
] as const) {
  document.getElementById(id)?.addEventListener('click', () =>
    fn().catch((e) => status(`Error: ${e?.shortMessage || e?.message || e}`)),
  );
}

status(
  CONTRACT
    ? `Contract ${CONTRACT} on BSC testnet. Connect a wallet to bid.`
    : 'Contract deployment pending — see README. Testnet only, no real funds.',
);
