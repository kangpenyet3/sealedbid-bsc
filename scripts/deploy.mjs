// Deploy SealedBidAuction to BSC testnet (chain 97).
// Usage: BURN_WALLETS_JSON=/path/burn-wallets.json bun scripts/deploy.mjs
//    or: BSC_TESTNET_PRIVATE_KEY=0x… bun scripts/deploy.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { formatEther } from 'viem';
import { abi, loadAccount, publicClient, walletFor } from './lib.mjs';

const account = loadAccount(0);
const balance = await publicClient.getBalance({ address: account.address });
console.log(`Deployer ${account.address} balance ${formatEther(balance)} tBNB (chain 97)`);
if (balance === 0n) {
  console.error('Balance is 0 — claim free tBNB from a BSC testnet faucet first.');
  process.exit(1);
}

const artifact = JSON.parse(
  readFileSync(new URL('../artifacts/contracts/SealedBidAuction.sol/SealedBidAuction.json', import.meta.url), 'utf8'),
);
const wallet = walletFor(account);
const hash = await wallet.deployContract({ abi, bytecode: artifact.bytecode });
console.log(`Deploy tx ${hash}`);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
console.log(`Contract ${receipt.contractAddress} block ${receipt.blockNumber} gasUsed ${receipt.gasUsed}`);

const deployment = {
  chainId: 97,
  contractAddress: receipt.contractAddress,
  deployTx: hash,
  deployer: account.address,
};
writeFileSync(new URL('../frontend/src/deployment.json', import.meta.url), JSON.stringify(deployment, null, 2) + '\n');
console.log('Wrote frontend/src/deployment.json');
