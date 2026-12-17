import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

export default buildModule('SealedBidAuctionModule', (m) => {
  const sealedBidAuction = m.contract('SealedBidAuction');
  return { sealedBidAuction };
});
