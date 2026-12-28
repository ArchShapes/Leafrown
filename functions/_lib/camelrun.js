// Server-side camelRun integration for durable AI agents.
// camelRun serves the Claude Managed Agents API. Keep CAMELRUN_API_KEY on
// the server and never send it to the browser.

import Anthropic from "@anthropic-ai/sdk";

// The SDK adds /v1 to each request path, so the base URL must not include it.
export const CAMELRUN_BASE_URL = "https://run.camelai.com/anthropic";
// The SDK's beta resources send this header on managed-agents requests.
export const CAMELRUN_BETA = "managed-agents-2026-04-01";
export const CAMELRUN_MODEL = "claude-sonnet-5-5";

const DEFAULT_TIMEOUT_MS = 120000;

export function createCamelRunClient(apiKey) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("CAMELRUN_API_KEY is not set.");
  return new Anthropic({
    baseURL: CAMELRUN_BASE_URL,
    apiKey: key,
    maxRetries: 1,
  });
}

function textFromContent(content) {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (block && block.type === "text" ? String(block.text || "") : ""))
    .join("");
}

export async function createCamelRunSession(client, options = {}) {
  const name = options.name || "Leafrown Agent";
  const environment = await client.beta.environments.create({
    name: `${name} environment`,
    config: { type: "cloud" },
  });
  const agent = await client.beta.agents.create({
    name,
    model: options.model || CAMELRUN_MODEL,
    system: options.system || "You are a helpful assistant. Be concise and follow exact wording requests.",
    tools: [{ type: "agent_toolset_20260401" }],
  });
  const session = await client.beta.sessions.create({
    agent: agent.id,
    environment_id: environment.id,
    title: options.title || "Leafrown camelRun check",
  });
  return { environment, agent, session };
}

export async function sendCamelRunMessage(client, sessionId, text, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const stream = await client.beta.sessions.events.stream(sessionId, {
    event_deltas: ["agent.message"],
  });

  let idle = null;
  let terminalError = null;
  const replies = [];
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { stream.controller?.abort(); } catch (err) {}
      reject(new Error(`camelRun turn timed out after ${timeoutMs} ms.`));
    }, timeoutMs);
  });

  const turn = (async () => {
    await client.beta.sessions.events.send(sessionId, {
      events: [{ type: "user.message", content: [{ type: "text", text }] }],
    });

    for await (const event of stream) {
      if (event.type === "session.error") {
        terminalError = event;
        break;
      }
      if (event.type === "agent.message") {
        replies.push(textFromContent(event.content));
      } else if (event.type === "session.status_idle") {
        idle = event;
        break;
      } else if (event.type === "session.status_terminated") {
        terminalError = event;
        break;
      }
    }
  })();

  try {
    await Promise.race([turn, timeout]);
  } finally {
    clearTimeout(timer);
    try { stream.controller?.abort(); } catch (err) {}
  }

  if (terminalError) {
    if (terminalError.type === "session.error") {
      const error = terminalError.error || {};
      throw new Error(`camelRun session error (${error.type || "unknown_error"}): ${error.message || "No message."}`);
    }
    throw new Error("camelRun session terminated before it became idle.");
  }
  if (!idle) throw new Error("camelRun event stream ended before session.status_idle.");
  const stopType = idle.stop_reason?.type;
  if (stopType !== "end_turn") {
    throw new Error(`camelRun turn stopped with "${stopType || "unknown"}" instead of end_turn.`);
  }

  const reply = replies.join("\n").trim();
  if (!reply) throw new Error("camelRun turn became idle without an agent.message.");

  return { reply, replies, idle };
}

export async function verifyCamelRunAgent(apiKey, options = {}) {
  const client = createCamelRunClient(apiKey);
  const { environment, agent, session } = await createCamelRunSession(client, options);

  const token = "CAMELRUN_READY";
  const first = await sendCamelRunMessage(
    client,
    session.id,
    `Reply with exactly ${token} and nothing else.`,
    options
  );
  if (!first.reply.includes(token)) {
    throw new Error(`camelRun first reply did not include the test token: ${first.reply}`);
  }

  const followUp = await sendCamelRunMessage(
    client,
    session.id,
    "Which exact word did you reply with a moment ago? Reply with that word only.",
    options
  );
  if (!followUp.reply.includes(token)) {
    throw new Error(`camelRun follow-up reply did not remember the test token: ${followUp.reply}`);
  }

  return {
    environmentId: environment.id,
    agentId: agent.id,
    sessionId: session.id,
    firstReply: first.reply,
    followUpReply: followUp.reply,
  };
}
