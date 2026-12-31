import { logger } from "./logger";
import { users } from "./users";

export async function signup(input: { email: string; phone: string }) {
  const user = await users.create(input);
  logger.info("signup complete", { userId: user.id });
  return user;
}
