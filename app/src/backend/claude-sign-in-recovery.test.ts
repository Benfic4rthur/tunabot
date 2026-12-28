import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ClaudeAgentClient } from "./claude-client";
import { runCauseEffect } from "./effect-boundary";
import { type AppServerNotification, getRecord, getString } from "./protocol";

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

it("opens a new Claude process after the sign-in is refused", async () => {
  const folder = mkdtempSync(join(tmpdir(), "claude-login-"));
  folders.push(folder);
  let opened = 0;
  const createQuery = ({ prompt }: { prompt: AsyncIterable<{ uuid?: string }> }) => {
    opened += 1;
    const refuses = opened === 1;
    let closed = false;
    const session_id = randomUUID();
    const messages = (async function* () {
      for await (const _message of prompt) {
        if (closed) return;
        const text = refuses ? "OAuth token has expired" : "Pronto.";
        yield {
          type: "assistant",
          ...(refuses ? { error: "authentication_failed" } : {}),
          message: {
            id: randomUUID(),
            type: "message",
            role: "assistant",
            content: [{ type: "text", text }],
            usage: {},
          },
          parent_tool_use_id: null,
          session_id,
          uuid: randomUUID(),
        };
        yield {
          type: "result",
          subtype: "success",
          is_error: refuses,
          result: text,
          usage: {},
          session_id,
          uuid: randomUUID(),
        };
      }
    })();
    return Object.assign(messages, {
      close: () => {
        closed = true;
      },
      initializationResult: async () => ({}),
      interrupt: async () => undefined,
      setModel: async () => undefined,
    });
  };
  const client = new ClaudeAgentClient(
    { executable: process.execPath, version: "2.1.358" },
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake covers only the query methods used here.
    createQuery as never,
    undefined,
    5_000,
    undefined,
    undefined,
    undefined,
    undefined,
    folder,
  );
  let finished = (_status: string | null) => {};
  client.on("notification", ({ method, params }: AppServerNotification) => {
    if (method === "turn/completed") finished(getString(getRecord(params, "turn"), "status"));
  });
  client.start();
  const ask = async (threadId: string) => {
    const done = new Promise<string | null>((resolve) => {
      finished = resolve;
    });
    await runCauseEffect(
      client.request("turn/start", { threadId, input: [{ type: "text", text: "Oi" }] }, (value) => value),
    );
    return await done;
  };
  try {
    const threadId = await runCauseEffect(
      client.request("thread/start", { cwd: folder, model: "claude-opus-5-6" }, (value) =>
        String(getString(getRecord(value, "thread"), "id")),
      ),
    );
    expect(await ask(threadId)).toBe("failed");
    await expect.poll(() => client.threadOpen(threadId)).toBe(false);
    expect(await ask(threadId)).toBe("completed");
    expect(opened).toBe(2);
    expect(client.threadOpen(threadId)).toBe(true);
  } finally {
    await runCauseEffect(client.stop()).catch(() => undefined);
  }
});
