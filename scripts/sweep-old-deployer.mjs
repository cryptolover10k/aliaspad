// Phase 0 sweep: move leftover tBNB from the retired/compromised spike address
// to the fresh deployer. Keys are read from .env files only, never printed.
// Old spike address (retired/compromised, historical): 0x11B0A4B35A6a01287e5733D437aa7C0488ACa384
import { createRequire } from "module";
import { readFileSync } from "fs";
const require = createRequire("/home/hatch/workspace/shadow-pass/package.json");
const ethers = require("ethers"); // v5

const parseEnv = (p) => Object.fromEntries(
  readFileSync(p, "utf8").trim().split("\n").map((l) => {
    const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)];
  })
);
const oldEnv = parseEnv("/home/hatch/workspace/aliaspad-spike/.env");
const newEnv = parseEnv("/home/hatch/workspace/aliaspad/.env");

const provider = new ethers.providers.JsonRpcProvider("https://bsc-testnet-dataseed.bnbchain.org", 97);
const oldWallet = new ethers.Wallet(oldEnv.SPIKE_PRIVATE_KEY, provider);
const newAddress = newEnv.DEPLOYER_ADDRESS;
console.log("old (retired) address:", oldWallet.address);
console.log("new deployer address:", newAddress);
if (oldWallet.address.toLowerCase() !== "0x11b0a4b35a6a01287e5733d437aa7c0488aca384") {
  console.error("ABORT: old key does not match expected retired spike address"); process.exit(1);
}
const bal = await provider.getBalance(oldWallet.address);
const gasPrice = ethers.BigNumber.from(100000000); // 0.1 gwei, BSC testnet minimum tip (spike-proven)
const gasCost = gasPrice.mul(21000);
console.log("old balance (tBNB):", ethers.utils.formatEther(bal));
if (bal.lte(gasCost)) { console.error("ABORT: balance too small to sweep"); process.exit(1); }
const value = bal.sub(gasCost);
const tx = await oldWallet.sendTransaction({ to: newAddress, value, gasLimit: 21000, gasPrice });
console.log("sweep tx:", tx.hash);
const receipt = await tx.wait();
console.log("status:", receipt.status, "block:", receipt.blockNumber, "gasUsed:", receipt.gasUsed.toString());
console.log("swept (tBNB):", ethers.utils.formatEther(value));
console.log("old balance after (tBNB):", ethers.utils.formatEther(await provider.getBalance(oldWallet.address)));
console.log("new balance after (tBNB):", ethers.utils.formatEther(await provider.getBalance(newAddress)));
