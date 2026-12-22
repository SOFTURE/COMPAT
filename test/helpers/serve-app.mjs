#!/usr/bin/env node
// A test app that serves its OpenAPI spec only while it runs, like an ASP.NET app with Swashbuckle.
// It reads APP_SPEC (default api/spec.json) from its working directory (the materialized ref) and listens on APP_PORT.
// APP_API_KEY: the spec needs an X-Internal-Api-Key header with this value, otherwise 401.
// APP_IGNORE_TERM=1: SIGTERM is ignored. APP_PID_FILE: the process id is written there.
// APP_START_DELAY_MS: how long the app "boots" before it listens. APP_EXIT_CODE: exit at once with it.
// APP_REQUEST_LOG: every answer is appended there as `<status> <url>`, before it is sent.
// APP_OUTLIVE_PARENT=1: when the spec is requested, the process that started this one (the shell of `run`) is
// stopped, and the spec is sent once that process is gone, like an answer from something that is not the app.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

if (process.env.APP_EXIT_CODE) {
  console.error("startup failed: missing connection string");
  process.exit(Number(process.env.APP_EXIT_CODE));
}
if (process.env.APP_IGNORE_TERM === "1") process.on("SIGTERM", () => {});
if (process.env.APP_PID_FILE) writeFileSync(process.env.APP_PID_FILE, String(process.pid));
const port = Number(process.env.APP_PORT);
const spec = readFileSync(process.env.APP_SPEC ?? "api/spec.json", "utf8");
const key = process.env.APP_API_KEY;
const parent = process.ppid;

function isParentGone() {
  try {
    process.kill(parent, 0);
    return false;
  } catch {
    return true;
  }
}

/** Calls `send` once the parent is gone; the parent's own parent sees it exit before that. */
function sendAfterParent(send) {
  if (isParentGone()) send();
  else setTimeout(() => sendAfterParent(send), 10);
}
const server = createServer((request, response) => {
  const answer = (status, headers) => {
    if (process.env.APP_REQUEST_LOG)
      appendFileSync(process.env.APP_REQUEST_LOG, `${status} ${request.url}\n`);
    response.writeHead(status, headers);
  };
  if (request.url === "/hc") {
    answer(200);
    response.end("Healthy");
    return;
  }
  if (request.url === "/swagger/v1/swagger.json") {
    if (key && request.headers["x-internal-api-key"] !== key) {
      answer(401);
      response.end();
      return;
    }
    const send = () => {
      answer(200, { "content-type": "application/json" });
      response.end(spec);
    };
    if (process.env.APP_OUTLIVE_PARENT === "1") {
      process.kill(parent, "SIGTERM");
      sendAfterParent(send);
    } else {
      send();
    }
    return;
  }
  answer(404);
  response.end();
});
setTimeout(
  () => {
    server.listen(port, "127.0.0.1", () => console.log(`listening on ${port}`));
  },
  Number(process.env.APP_START_DELAY_MS ?? 0),
);
