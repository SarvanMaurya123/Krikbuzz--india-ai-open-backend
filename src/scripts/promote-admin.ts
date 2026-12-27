import { z } from "zod";
import { closeDatabase, connectDatabase } from "../config/database.js";
import { logger } from "../config/logger.js";
import { setUserRoleByEmail } from "../modules/admin/admin.service.js";

async function promote(emailInput: string): Promise<void> {
  const email = z.string().trim().toLowerCase().email().parse(emailInput);
  await connectDatabase();
  try {
    const user = await setUserRoleByEmail(email, "admin");
    process.stdout.write(`User ${user.email} now has role ${user.role}\n`);
  } finally {
    await closeDatabase();
  }
}

const email = process.argv[2];
if (!email) {
  process.stderr.write("Usage: pnpm admin:promote <email>\n");
  process.exit(1);
}

promote(email).catch((error) => {
  logger.error(
    {
      err:
        error instanceof Error
          ? { name: error.name, message: error.message }
          : error,
    },
    "Admin promotion failed",
  );
  process.exit(1);
});
