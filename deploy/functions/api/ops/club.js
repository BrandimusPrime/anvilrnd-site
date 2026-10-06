// GET /api/ops/club  (Authorization: Bearer <OPS_TOKEN>) — ANVIL//OPS read-only Spares Club feed, live from Stripe subscriptions on the club price.
// Counts only: no customer ids, names or emails. "active" = active + trialing (same rule /api/club/subscribe uses for spots left).
import { opsHandler, clubStats } from "../../../lib/anvil-ops.js";

export const onRequest = opsHandler(async ({ env }) => clubStats(env));
