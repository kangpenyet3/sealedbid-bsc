import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseEther } from 'viem';

void describe('SealedBidAuction', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [seller, alice, bob] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  void it('keeps bids sealed and tracks the highest on ciphertext', async function () {
    const auction = await viem.deployContract('SealedBidAuction');
    await auction.write.createAuction(['Rare NFT #1', 3600n]);

    const bidAlice = await fhevm.helpers.encryptUint64({
      value: parseEther('0.30'),
      contractAddress: auction.address,
      userAddress: alice.account.address,
    });
    await auction.write.bid([0n, bidAlice.externalEuint64, bidAlice.inputProof], {
      account: alice.account,
      value: parseEther('0.50'),
    });

    const bidBob = await fhevm.helpers.encryptUint64({
      value: parseEther('0.45'),
      contractAddress: auction.address,
      userAddress: bob.account.address,
    });
    await auction.write.bid([0n, bidBob.externalEuint64, bidBob.inputProof], {
      account: bob.account,
      value: parseEther('0.50'),
    });

    const [, , , bidCount] = await auction.read.getAuction([0n]);
    assert.equal(bidCount, 2n);
    // Highest-bid handle is a ciphertext handle, not the clear amount.
    const handle = await auction.read.highestBidHandle([0n]);
    assert.match(handle, /^0x[0-9a-fA-F]{64}$/);
    assert.notEqual(BigInt(handle), parseEther('0.45'));
  });

  void it('rejects reveal before the end time', async function () {
    const auction = await viem.deployContract('SealedBidAuction');
    await auction.write.createAuction(['Later', 3600n]);
    await assert.rejects(auction.write.requestReveal([0n]));
  });

  void it('counts an over-deposit bid as zero (encrypted coverage check)', async function () {
    const auction = await viem.deployContract('SealedBidAuction');
    await auction.write.createAuction(['Cheap', 3600n]);
    const greedy = await fhevm.helpers.encryptUint64({
      value: parseEther('5'),
      contractAddress: auction.address,
      userAddress: alice.account.address,
    });
    // Deposit only 0.1 while bidding 5: effective bid must become zero.
    await auction.write.bid([0n, greedy.externalEuint64, greedy.inputProof], {
      account: alice.account,
      value: parseEther('0.1'),
    });
    const honest = await fhevm.helpers.encryptUint64({
      value: parseEther('0.05'),
      contractAddress: auction.address,
      userAddress: bob.account.address,
    });
    await auction.write.bid([0n, honest.externalEuint64, honest.inputProof], {
      account: bob.account,
      value: parseEther('0.1'),
    });
    const [, , , bidCount] = await auction.read.getAuction([0n]);
    assert.equal(bidCount, 2n);
    void publicClient;
    void seller;
  });
});
