# SealedBid BSC

Confidential sealed-bid auctions on **BNB Smart Chain testnet** (chain 97) with
the **Zama Protocol (FHE)** — built for the BNB Chain Privacy Hackathon, Zama
track ("Confidential Onchain Finance").

Bid amounts are encrypted (`euint64`) in the bidder's browser with
`@fhevm/sdk`. The contract computes the highest bid and the leader directly
on ciphertexts (`FHE.gt` + `FHE.select`), checks each bid against its public
escrow deposit without leaking the amount (`FHE.le` + `FHE.select`), and only
makes the winning bid and winner publicly decryptable after the deadline.
Settlement verifies the Zama KMS decryption proof on-chain
(`FHE.checkSignatures`), pays the seller from the winner's deposit, and
refunds all remaining deposits. Losing bids are never revealed.

## Why FHE is essential here

A sealed-bid auction is impossible on a transparent chain without a trusted
party: bids would be visible (front-running, collusion) or need commit-reveal
(all bids revealed at the end, losers included). With FHE the auction logic
runs on encrypted bids, and only the winner is ever decrypted.

## Stack

- Solidity `SealedBidAuction` inheriting `ZamaBscConfig`
  (`@fhevm/solidity` 0.14, BSC testnet coprocessor built in)
- Hardhat 3 + Viem + Ignition (official `zama-ai/fhevm-hardhat-template`)
- Frontend: static page in `frontend/`, TypeScript + viem + `@fhevm/sdk`
  (`bscTestnet` preset, relayer `https://relayer.testnet.zama.org`),
  bundled with `bun build`

## Run locally

```bash
bun install        # npm install also works outside restricted proxies
bun x hardhat build
bun x hardhat test # 3 passing: sealed bidding, reveal guard, over-deposit check
bun run build:frontend   # bundles frontend/src/main.ts -> frontend/dist/main.js
# then serve the frontend/ folder with any static file server
```

## Deploy + end-to-end on BSC testnet

Needs a wallet with free testnet tBNB (official faucet:
https://www.bnbchain.org/en/testnet-faucet). Keys are read from the
environment or a local burn-wallet JSON and are never printed.

```bash
BURN_WALLETS_JSON=/path/to/burn-wallets.json bun run deploy:bsc-testnet
# writes the address to frontend/src/deployment.json; rebuild the frontend after
BURN_WALLETS_JSON=/path/to/burn-wallets.json bun run e2e:bsc-testnet
# create -> 2 sealed bids -> reveal -> public decrypt -> settle -> refunds
```

Alternatively `BSC_TESTNET_PRIVATE_KEY=0x…` works for the deploy script, and
`bun run deploy:bscTestnet` deploys via Hardhat Ignition.

## Deployment

- Network: BSC testnet, chain 97
- Contract: [`0x565f603523b92664ebf483c29e0d293c1689d5a0`](https://testnet.bscscan.com/address/0x565f603523b92664ebf483c29e0d293c1689d5a0) (deploy tx `0x0f7e4a316d1d34c7f72d663e506d652fd9ec28cdf7e9c4e92b72d8b738dede96`)
- End-to-end verified on testnet 17 Dec 2026: auction #1, two sealed bids
  (0.003 / 0.004 tBNB), winner publicly decrypted and settled with the KMS
  proof, deposits refunded. The losing bid was never revealed.
- HackQuest project: https://www.hackquest.io/projects/SealedBid-BSC

Testnet only. No real funds.
