import { getBalance, grantCredit } from "../src/lib/credit";

const amount = Number(process.argv[2]);
if (!Number.isInteger(amount) || amount < 1) {
  console.error("Uso: npx tsx scripts/grant-credit.ts <intero positivo>");
  process.exit(1);
}

const balance = grantCredit(amount);
console.log(`balance ${balance}`);
if (balance !== getBalance()) {
  process.exit(1);
}
