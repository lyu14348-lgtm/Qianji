import { initializeMailBudget } from "../server/mail-budget.mjs";
const [file, daily, total] = process.argv.slice(2);
if (!file || !daily || !total || process.argv.length !== 5)
  throw new Error(
    "Usage: node scripts/mail-budget.mjs ABSOLUTE_PRIVATE_FILE DAILY_LIMIT TOTAL_LIMIT",
  );
initializeMailBudget(file, { daily: Number(daily), total: Number(total) });
console.log(
  JSON.stringify({
    initialized: true,
    daily: Number(daily),
    total: Number(total),
    note: "Existing budgets cannot be overwritten. Independently check provider free quota and all other senders before approval.",
  }),
);
