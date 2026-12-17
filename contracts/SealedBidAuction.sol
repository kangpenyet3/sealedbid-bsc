// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64, eaddress, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title SealedBid BSC — confidential sealed-bid auctions on BNB Smart Chain
/// @notice Bid amounts stay encrypted (FHE euint64). The contract computes the
///         highest bid and the leader directly on ciphertexts, so losing bids
///         are never revealed. Only the winning amount and winner address are
///         made publicly decryptable after the auction ends, and settlement
///         verifies the KMS decryption proof on-chain.
/// @dev Deposits are public testnet BNB escrow. A bid is only counted when it
///      does not exceed the bidder's deposit; that check also runs encrypted
///      (FHE.le + FHE.select), so an over-deposit bid silently counts as zero
///      without leaking its amount.
contract SealedBidAuction is ZamaBscConfig {
    struct Auction {
        address seller;
        string title;
        uint64 endTime;
        euint64 highestBid;
        eaddress leader;
        uint256 bidCount;
        bool revealRequested;
        bool settled;
        address winner;
        uint64 winningBid;
    }

    uint256 public auctionCount;
    mapping(uint256 => Auction) private _auctions;
    /// @notice Public escrow deposit per auction per bidder (wei).
    mapping(uint256 => mapping(address => uint256)) public deposits;
    mapping(uint256 => address[]) private _bidders;
    mapping(uint256 => mapping(address => bool)) private _seen;

    event AuctionCreated(uint256 indexed id, address indexed seller, string title, uint64 endTime);
    event BidPlaced(uint256 indexed id, address indexed bidder, uint256 deposit);
    event RevealRequested(uint256 indexed id);
    event Settled(uint256 indexed id, address indexed winner, uint64 winningBid);
    event Refunded(uint256 indexed id, address indexed bidder, uint256 amount);

    error AuctionMissing();
    error AuctionEnded();
    error AuctionNotEnded();
    error AlreadySettled();
    error RevealNotRequested();
    error BadSettlement();

    function createAuction(string calldata title, uint64 durationSeconds) external returns (uint256 id) {
        id = auctionCount++;
        Auction storage a = _auctions[id];
        a.seller = msg.sender;
        a.title = title;
        a.endTime = uint64(block.timestamp) + durationSeconds;
        a.highestBid = FHE.asEuint64(0);
        a.leader = FHE.asEaddress(address(0));
        FHE.allowThis(a.highestBid);
        FHE.allowThis(a.leader);
        emit AuctionCreated(id, msg.sender, title, a.endTime);
    }

    /// @notice Place a sealed bid. `msg.value` is the public escrow deposit;
    ///         the encrypted bid amount (wei, fits euint64) must not exceed it.
    function bid(uint256 id, externalEuint64 encryptedAmount, bytes calldata inputProof) external payable {
        Auction storage a = _auctions[id];
        if (a.seller == address(0)) revert AuctionMissing();
        if (block.timestamp >= a.endTime) revert AuctionEnded();

        deposits[id][msg.sender] += msg.value;
        if (!_seen[id][msg.sender]) {
            _seen[id][msg.sender] = true;
            _bidders[id].push(msg.sender);
        }

        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        // Valid only if amount <= total deposit; otherwise counts as zero.
        ebool covered = FHE.le(amount, FHE.asEuint64(uint64(deposits[id][msg.sender])));
        euint64 effective = FHE.select(covered, amount, FHE.asEuint64(0));

        ebool isHigher = FHE.gt(effective, a.highestBid);
        a.highestBid = FHE.select(isHigher, effective, a.highestBid);
        a.leader = FHE.select(isHigher, FHE.asEaddress(msg.sender), a.leader);
        FHE.allowThis(a.highestBid);
        FHE.allowThis(a.leader);
        // The bidder may decrypt their own effective bid to confirm it counted.
        FHE.allow(effective, msg.sender);

        a.bidCount++;
        emit BidPlaced(id, msg.sender, msg.value);
    }

    /// @notice After the end time, anyone can request public decryption of
    ///         ONLY the winning bid and winner. Losing bids stay encrypted.
    function requestReveal(uint256 id) external {
        Auction storage a = _auctions[id];
        if (a.seller == address(0)) revert AuctionMissing();
        if (block.timestamp < a.endTime) revert AuctionNotEnded();
        if (a.settled) revert AlreadySettled();
        a.highestBid = FHE.makePubliclyDecryptable(a.highestBid);
        a.leader = FHE.makePubliclyDecryptable(a.leader);
        a.revealRequested = true;
        emit RevealRequested(id);
    }

    /// @notice Settle with the KMS-verified cleartexts from public decryption.
    /// @param abiEncodedCleartexts abi.encode(uint64 winningBid, address winner)
    function settle(uint256 id, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof) external {
        Auction storage a = _auctions[id];
        if (!a.revealRequested) revert RevealNotRequested();
        if (a.settled) revert AlreadySettled();

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = euint64.unwrap(a.highestBid);
        handles[1] = eaddress.unwrap(a.leader);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        (uint64 winningBid, address winner) = abi.decode(abiEncodedCleartexts, (uint64, address));
        a.settled = true;
        a.winner = winner;
        a.winningBid = winningBid;
        emit Settled(id, winner, winningBid);

        if (winner != address(0) && winningBid > 0) {
            if (deposits[id][winner] < winningBid) revert BadSettlement();
            deposits[id][winner] -= winningBid;
            (bool ok, ) = a.seller.call{value: winningBid}("");
            require(ok, "seller payment failed");
        }
    }

    /// @notice Withdraw the remaining escrow deposit after settlement.
    function withdrawDeposit(uint256 id) external {
        Auction storage a = _auctions[id];
        if (!a.settled) revert AuctionNotEnded();
        uint256 amount = deposits[id][msg.sender];
        deposits[id][msg.sender] = 0;
        if (amount > 0) {
            (bool ok, ) = msg.sender.call{value: amount}("");
            require(ok, "refund failed");
            emit Refunded(id, msg.sender, amount);
        }
    }

    function getAuction(
        uint256 id
    )
        external
        view
        returns (
            address seller,
            string memory title,
            uint64 endTime,
            uint256 bidCount,
            bool revealRequested,
            bool settled,
            address winner,
            uint64 winningBid
        )
    {
        Auction storage a = _auctions[id];
        return (a.seller, a.title, a.endTime, a.bidCount, a.revealRequested, a.settled, a.winner, a.winningBid);
    }

    /// @notice Encrypted handles, for SDK decryption flows in the frontend.
    function highestBidHandle(uint256 id) external view returns (euint64) {
        return _auctions[id].highestBid;
    }

    function leaderHandle(uint256 id) external view returns (eaddress) {
        return _auctions[id].leader;
    }

    function biddersOf(uint256 id) external view returns (address[] memory) {
        return _bidders[id];
    }
}
