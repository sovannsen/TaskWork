/**
 * /api/cron — the scheduled send.
 *
 * Called by Vercel on the schedule in vercel.json. Vercel attaches
 * `Authorization: Bearer <CRON_SECRET>` to its own calls, which is what stops
 * anyone else triggering your report by visiting this URL.
 *
 * The same endpoint accepts an `x-cron-key` header carrying the same secret,
 * so an external pinger (cron-job.org and similar, both free) can add extra
 * runs on plans where one cron a day is not enough. Sending twice is harmless:
 * the idempotency check in runSend means only the first one of the day does
 * anything.
 */

import { checkCronAccess, json, route } from '../lib/http.js';
import { runSend } from '../lib/scheduler.js';
import { createStore } from '../lib/store.js';

export default route(async (req, res) => {
  checkCronAccess(req);

  const store = createStore();
  const result = await runSend(store, { source: 'cron' });

  // Always 200 for a decision not to send — "it is Saturday" is a correct
  // outcome, and a non-200 would show up as a failed cron run in the Vercel
  // dashboard every weekend.
  return json(res, 200, { ok: true, data: result });
}, { methods: ['GET', 'POST'] });
