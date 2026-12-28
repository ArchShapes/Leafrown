// Run one camelRun check: create a session, send a test message, then send a
// follow-up in the same session. Reads CAMELRUN_API_KEY from the environment.

import { verifyCamelRunAgent } from "../functions/_lib/camelrun.js";

const apiKey = process.env.CAMELRUN_API_KEY;

try {
  const result = await verifyCamelRunAgent(apiKey);
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
} catch (err) {
  const status = err && err.status ? ` (HTTP ${err.status})` : "";
  const message = err && err.message ? err.message : String(err);
  console.error(`camelRun check failed${status}: ${message}`);
  process.exitCode = 1;
}
