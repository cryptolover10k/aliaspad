// Clearly-labelled SAMPLE launches, shown only when config.json has no
// configured launches / pool. Never presented as chain data.
const now = Math.floor(Date.now() / 1000);
const alias = (hex, tickets) => ({ aliasId: 'alias·' + hex + ' (sample)', tickets });
export const SAMPLE_LAUNCHES = [
  {
    launchId: 1, sample: true, name: 'Night Market', symbol: 'NMRKT',
    targetTbnb: 3.2, raisedTbnb: 2.4, epoch: 3, epochEndsAt: now + 42 * 60,
    capPerAlias: 5, anonymitySet: 128, status: 'open',
    creator: '0x0000000000000000000000000000000000000000',
    aliases: [alias('8f3ac21d', 5), alias('41be09a7', 3), alias('c77d5e10', 3), alias('09aa6f4b', 2), alias('e21c8840', 2), alias('5d0b93f6', 1)],
    proof: { supply: '1,000,000 fixed · no mint function', split: '80% pool / 20% reserve for alias claims', lp: 'LP burned to dead address at launch', refund: 'Target missed → full 0.1 tBNB refund per ticket (ZK claim, mode 4)' },
  },
  {
    launchId: 2, sample: true, name: 'Quiet Orchard', symbol: 'QORCH',
    targetTbnb: 1.6, raisedTbnb: 0.7, epoch: 1, epochEndsAt: now + 18 * 60,
    capPerAlias: 5, anonymitySet: 7, status: 'open',
    creator: '0x0000000000000000000000000000000000000000',
    aliases: [alias('aa10c3d9', 4), alias('3f77b201', 2), alias('90de51aa', 1)],
    proof: { supply: '1,000,000 fixed · no mint function', split: '80% pool / 20% reserve for alias claims', lp: 'LP burned to dead address at launch', refund: 'Target missed → full 0.1 tBNB refund per ticket (ZK claim, mode 4)' },
  },
  {
    launchId: 3, sample: true, name: 'Paper Lantern', symbol: 'PLANT',
    targetTbnb: 3.2, raisedTbnb: 3.2, epoch: 6, epochEndsAt: now - 3600,
    capPerAlias: 5, anonymitySet: 214, status: 'launched',
    creator: '0x0000000000000000000000000000000000000000',
    aliases: [alias('1b2c3d4e', 5), alias('f00d1234', 5), alias('77aa88bb', 4), alias('cafe0001', 3)],
    proof: { supply: '1,000,000 fixed · no mint function', split: '80% pool / 20% reserve for alias claims', lp: 'LP burned — pool seeded 800,000 PLANT / 3.2 tBNB', refund: 'Launched — claim reserve tokens to a fresh address (ZK claim, mode 3)' },
  },
];
