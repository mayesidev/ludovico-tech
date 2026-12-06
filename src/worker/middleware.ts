import type { Context } from "hono";
import type { AppEnv } from "./env";
import { getAuthenticatedUser } from "./env";

export const mutationUser = async (c: Context<AppEnv>) => {
  const user = await getAuthenticatedUser(c.env, c.req.raw);
  return user;
};
