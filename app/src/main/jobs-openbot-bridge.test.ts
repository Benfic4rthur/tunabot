import { EventEmitter } from "node:events";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AccountUsage,
  type AgentEvent,
  type AgentModelOption,
  type AgentProviderStatus,
  type AgentRuntimeSnapshot,
  type AgentSummary,
  type ConversationSnapshot,
  isAvatarSeed,
  type QueueSnapshot,
} from "@openbot/contracts/ipc";
import type { JobPermission } from "@openbot/contracts/ipc-jobs";
import { plainMarkdownPreview } from "@openbot/contracts/job-view";
import type { CauseCode } from "@openbot/telemetry";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { FailureSignal } from "../backend/agent/failure-signal";
import {
  createOpenBotLiveBridge,
  extractLiveActivity,
  isJobAgent,
  type LiveBridgeAgentFolders,
  type LiveBridgeAgentService,
} from "./jobs-openbot-bridge";
import { AGENT_WAITING } from "./leaked-reasoning";

type BridgeListener = ((event: AgentEvent) => void) | ((failure: FailureSignal) => void);

function createFakeEnvironment(options?: {
  folderOutcome?: "added" | "refused";
  turnStatus?: "completed" | "failed" | "interrupted";
  errorMessage?: string;
  startFailure?: string;
  failureCause?: CauseCode;
  requeueOnTurnEnd?: boolean;
  emitUsageLimitAfterMs?: { delayMs: number; resetsAt: number | null; provider?: "codex" | "claude" | "antigravity" };
  runtimeSnapshot?: Partial<AgentRuntimeSnapshot>;
  runtimeSnapshotAfterTurn?: Partial<AgentRuntimeSnapshot>;
  usage?: AccountUsage;
  scopedUsage?: AccountUsage;
  emitUsageChanged?: AccountUsage;
  holdOnSend?: boolean;
  keepsWorking?: boolean;
  keepsAllWorking?: boolean;
  refusesNotices?: boolean;
  failOnlyOnSendIndex?: number;
  assistantReplies?: Array<{ text: string; itemType?: string }>;
}) {
  const emitter = new EventEmitter();
  const callOrder: string[] = [];
  const agents: AgentSummary[] = [];
  const messagesByAgent = new Map<string, ConversationSnapshot["messages"]>();
  const queuedByAgent = new Map<string, string[]>();
  const cancelledDeliveries: Array<{ agentId: string; deliveryId: string }> = [];
  const deletedAgents: string[] = [];
  const returnedQuotas: string[] = [];
  const interruptedTurns: Array<{ agentId: string; turnId: string }> = [];
  const notices: string[] = [];
  const sentPrompts: Array<{ agentId: string; text: string }> = [];
  let sendCount = 0;
  let currentRuntime: AgentRuntimeSnapshot = {
    agents: [],
    activeTurns: [],
    work: [],
    latestMessages: [],
    attentionComplete: true,
    pendingPrompts: [],
    pendingApprovals: [],
    pendingBrowserTakeovers: [],
    failedTurns: [],
    ...options?.runtimeSnapshot,
  };
  const permissionAnswers: Array<Parameters<LiveBridgeAgentService["respondToApproval"]>[0]> = [];
  const createdInputs: Array<{
    name: string;
    description?: string;
    avatarSeed?: string;
    provider?: string;
    model?: string;
    reasoningEffort?: string;
    workspaceOnly?: boolean;
  }> = [];
  const updatedInputs: Array<{ agentId: string; model?: string; reasoningEffort?: string; access?: string }> = [];

  const models: AgentModelOption[] = [
    {
      provider: "codex",
      id: "gpt-6.3-astra",
      name: "GPT-6.3-Astra",
      description: "Astra",
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "codex",
      id: "gpt-6.1-sol",
      name: "GPT-6.1-Sol",
      description: "Sol",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["low", "medium", "high"],
    },
    {
      provider: "claude",
      id: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      description: "Haiku",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["medium"],
    },
    {
      provider: "claude",
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      description: "Opus",
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity",
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      description: "Neon",
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: ["low", "medium", "high"],
    },
  ];

  const providers: AgentProviderStatus[] = [
    {
      id: "codex",
      displayName: "GPT (Codex)",
      state: "available",
      off: false,
      version: "0.178.0",
      message: null,
    },
    {
      id: "claude",
      displayName: "Claude",
      state: "available",
      off: false,
      version: "2.1.0",
      message: null,
    },
    {
      id: "antigravity",
      displayName: "Antigravity",
      state: "available",
      off: false,
      version: "1.6.0",
      message: null,
    },
  ];

  const service: LiveBridgeAgentService = {
    getStatus: () => ({ providers }),
    getRuntimeSnapshot: () => currentRuntime,
    getTurnUsage: () => [],
    getUsage: (agentId?: string) =>
      Effect.succeed(agentId && options?.scopedUsage ? options.scopedUsage : (options?.usage ?? { limits: [] })),
    listQueue: (agentId: string): QueueSnapshot => ({
      agentId,
      deliveries: (queuedByAgent.get(agentId) ?? []).map((id, index) => ({
        id,
        recipientAgentId: agentId,
        messageId: id,
        text: "",
        attachments: [],
        replyToMessageId: null,
        status: "queued",
        position: index + 1,
        turnId: null,
        error: null,
        createdAt: new Date().toISOString(),
        sender: { kind: "user" },
      })),
    }),
    cancelQueuedMessage: (agentId: string, deliveryId: string) => {
      cancelledDeliveries.push({ agentId, deliveryId });
      const current = queuedByAgent.get(agentId) ?? [];
      queuedByAgent.set(
        agentId,
        current.filter((id) => id !== deliveryId),
      );
      return Effect.void;
    },
    sendQueuedMessage: (input: { agentId: string; text: string }) => {
      const id = `notice_${notices.length + 1}`;
      notices.push(input.text);
      queuedByAgent.set(input.agentId, [...(queuedByAgent.get(input.agentId) ?? []), id]);
      return Effect.succeed({
        messageId: id,
        deliveries: [{ id, recipientAgentId: input.agentId, status: "queued" as const, position: 1 }],
      });
    },
    steerQueuedMessage: ({ agentId, deliveryId }: { agentId: string; deliveryId: string }) => {
      if (options?.refusesNotices) return Effect.fail(lifecycleFailure("This agent cannot take a message now."));
      queuedByAgent.set(
        agentId,
        (queuedByAgent.get(agentId) ?? []).filter((id) => id !== deliveryId),
      );
      return Effect.void;
    },
    respondToApproval: (input: Parameters<LiveBridgeAgentService["respondToApproval"]>[0]) => {
      permissionAnswers.push(input);
      emitter.emit("event", {
        type: "agent-input-resolved",
        kind: "approval",
        requestId: input.requestId,
        agentId: "agent_1",
      });
      return Effect.void;
    },
    quotaReturned: (provider: string) => {
      returnedQuotas.push(provider);
      return Effect.void;
    },
    interrupt: (agentId: string, turnId: string) => {
      interruptedTurns.push({ agentId, turnId });
      currentRuntime = {
        ...currentRuntime,
        activeTurns: currentRuntime.activeTurns.filter((turn) => turn.turnId !== turnId),
      };
      return Effect.void;
    },
    deleteAgent: (agentId: string) => {
      if (currentRuntime.activeTurns.some((turn) => turn.agentId === agentId))
        return Effect.die(new Error("The agent is working."));
      deletedAgents.push(agentId);
      const idx = agents.findIndex((entry) => entry.id === agentId);
      if (idx >= 0) agents.splice(idx, 1);
      queuedByAgent.delete(agentId);
      return Effect.void;
    },
    listModels: () => [...models],
    listAgents: () => [...agents],
    createAgentProfile: (input: Parameters<LiveBridgeAgentService["createAgentProfile"]>[0]) => {
      callOrder.push("createAgentProfile");
      if (!isAvatarSeed(input.avatarSeed)) {
        return Effect.fail(lifecycleFailure("Invalid avatar seed."));
      }
      if ((input.description ?? "").length > INPUT_LIMITS.agentDescription) {
        return Effect.fail(lifecycleFailure("Agent description is too long."));
      }
      createdInputs.push({ ...input });
      const id = `agent_${agents.length + 1}`;
      const summary = {
        id,
        name: input.name,
        provider: input.provider ?? "codex",
        model: input.model ?? "gpt-6.3-astra",
        reasoningEffort: input.reasoningEffort ?? "high",
        title: "",
        description: input.description ?? "",
        notifications: false,
        threadId: null,
        workspacePath: "",
        preview: "",
        updatedAt: null,
        avatarSeed: input.avatarSeed,
        avatarHue: null,
        avatarUrl: null,
        ...(input.workspaceOnly ? { access: "workspace" as const } : {}),
        additionalFolders: [],
      } satisfies AgentSummary;
      agents.push(summary);
      messagesByAgent.set(id, []);
      return Effect.succeed(summary);
    },
    updateAgent: (input: Parameters<LiveBridgeAgentService["updateAgent"]>[0]) => {
      callOrder.push("updateAgent");
      updatedInputs.push({ ...input });
      const existing = agents.find((entry) => entry.id === input.agentId);
      if (existing) {
        if (input.model) existing.model = input.model;
        if (input.reasoningEffort) {
          existing.reasoningEffort = input.reasoningEffort;
        }
        if (input.access) existing.access = input.access;
      }
      if (!existing) throw new Error(`Unknown agent ${input.agentId}`);
      return Effect.succeed(existing);
    },
    readConversation: (agentId: string) =>
      Effect.succeed({
        agentId,
        threadId: null,
        activeTurnId: null,
        revision: 1,
        messages: [...(messagesByAgent.get(agentId) ?? [])],
      }),
    sendMessage: (input: { agentId: string; text: string }) => {
      callOrder.push("sendMessage");
      sentPrompts.push(input);
      sendCount += 1;
      const shouldFailThisSend =
        options?.failOnlyOnSendIndex === undefined || options.failOnlyOnSendIndex === sendCount;
      const list = messagesByAgent.get(input.agentId) ?? [];
      const deliveryId = `del_${sendCount}`;
      const userId = `msg_user_${list.length + 1}`;
      const assistantId = `msg_assistant_${list.length + 2}`;
      list.push({
        id: userId,
        author: "user",
        text: input.text,
        createdAt: new Date().toISOString(),
        status: "completed",
      });
      if ((options?.keepsWorking && sendCount === 1) || options?.keepsAllWorking) {
        const turn = { agentId: input.agentId, threadId: `thread_${sendCount}`, turnId: `turn_${sendCount}` };
        currentRuntime = { ...currentRuntime, activeTurns: [...currentRuntime.activeTurns, turn] };
        queueMicrotask(() => emitter.emit("event", { type: "turn-started", ...turn }));
        return Effect.succeed({
          messageId: userId,
          deliveries: [
            { id: deliveryId, recipientAgentId: input.agentId, status: "starting" as const, position: null },
          ],
        });
      }
      if (shouldFailThisSend && options?.holdOnSend) {
        queuedByAgent.set(input.agentId, [...(queuedByAgent.get(input.agentId) ?? []), deliveryId]);
        if (options.runtimeSnapshotAfterTurn) {
          currentRuntime = { ...currentRuntime, ...options.runtimeSnapshotAfterTurn };
        }
        return Effect.succeed({
          messageId: userId,
          deliveries: [{ id: deliveryId, recipientAgentId: input.agentId, status: "queued" as const, position: 1 }],
        });
      }
      queueMicrotask(() => {
        if (options?.startFailure) {
          emitter.emit("event", {
            type: "error",
            agentId: input.agentId,
            code: "delivery_start_failed",
            message: options.startFailure,
          });
          return;
        }
        if (shouldFailThisSend && options?.emitUsageChanged) {
          emitter.emit("event", {
            type: "usage-changed",
            usage: options.emitUsageChanged,
          });
        }
        if (shouldFailThisSend && options?.failureCause) {
          emitter.emit("failure", {
            code: "agent_error",
            agentId: input.agentId,
            causeCode: options.failureCause,
            turnId: `turn_${sendCount}`,
            severity: "error",
          });
        }
        if (shouldFailThisSend && options?.errorMessage) {
          emitter.emit("event", {
            type: "error",
            agentId: input.agentId,
            code: "turn_error",
            message: options.errorMessage,
          });
        }
        const effectiveStatus = shouldFailThisSend ? (options?.turnStatus ?? "completed") : "completed";
        if (effectiveStatus === "completed") {
          const repliesToPush = options?.assistantReplies ?? [
            { text: "NADA A FAZER\nVersão validada com sucesso: 1.4.2." },
          ];
          repliesToPush.forEach((reply, idx) => {
            list.push({
              id: `${assistantId}_${idx}`,
              author: "assistant",
              text: reply.text,
              ...(reply.itemType ? { itemType: reply.itemType } : {}),
              createdAt: new Date().toISOString(),
              status: "completed",
            });
          });
        } else if (options?.requeueOnTurnEnd) {
          queuedByAgent.set(input.agentId, [...(queuedByAgent.get(input.agentId) ?? []), deliveryId]);
          emitter.emit("event", {
            type: "queue-changed",
            snapshot: {
              agentId: input.agentId,
              deliveries: [{ id: deliveryId, status: "queued" }],
            },
          });
        }
        if (shouldFailThisSend && options?.runtimeSnapshotAfterTurn) {
          currentRuntime = { ...currentRuntime, ...options.runtimeSnapshotAfterTurn };
        }
        emitter.emit("event", {
          type: "turn-completed",
          agentId: input.agentId,
          threadId: "thread_1",
          turnId: `turn_${sendCount}`,
          status: effectiveStatus,
        });
        if (shouldFailThisSend && options?.emitUsageLimitAfterMs) {
          const { delayMs, resetsAt, provider } = options.emitUsageLimitAfterMs;
          setTimeout(() => {
            emitter.emit("event", {
              type: "usage-limit-reached",
              agentId: input.agentId,
              provider: provider ?? "codex",
              resetsAt,
              agentCount: 1,
            });
          }, delayMs);
        }
      });
      return Effect.succeed({
        messageId: userId,
        deliveries: [{ id: deliveryId, recipientAgentId: input.agentId, status: "starting" as const, position: null }],
      });
    },
    on: (event: "event" | "failure", listener: BridgeListener) => emitter.on(event, listener),
    off: (event: "event" | "failure", listener: BridgeListener) => emitter.off(event, listener),
  };

  const attach = (kind: "add" | "addTaskFolder") => async (agentId: string, path: string) => {
    callOrder.push(`folders.${kind}:${agentId}:${path}`);
    if (options?.folderOutcome === "refused") {
      return {
        outcome: "refused" as const,
        path,
        refusal: "missing" as const,
        list: { workspace: path, shared: path, folders: [], excluded: [] },
      };
    }
    const targetAgent = agents.find((entry) => entry.id === agentId);
    if (targetAgent) {
      const nextFolders = [...(targetAgent.additionalFolders ?? [])];
      if (!nextFolders.includes(path)) nextFolders.push(path);
      targetAgent.additionalFolders = nextFolders;
    }
    return {
      outcome: "added" as const,
      path,
      replaced: [],
      list: { workspace: path, shared: path, folders: [{ path, found: true }], excluded: [] },
    };
  };
  const folders: LiveBridgeAgentFolders = { add: attach("add"), addTaskFolder: attach("addTaskFolder") };

  return {
    service,
    folders,
    callOrder,
    sentPrompts,
    notices,
    say: (agentId: string, text: string) =>
      messagesByAgent.get(agentId)?.push({
        id: `said_${text.length}`,
        author: "assistant",
        text,
        itemType: "final_answer",
        createdAt: new Date().toISOString(),
        status: "completed",
      }),
    createdInputs,
    updatedInputs,
    cancelledDeliveries,
    deletedAgents,
    interruptedTurns,
    permissionAnswers,
    returnedQuotas,
    emitter,
  };
}

describe("extractLiveActivity", () => {
  const said = (id: string, text: string, itemType?: string) => ({ id, author: "assistant", text, itemType });
  const list = "- [x] Criar a química - [~] Mostrar em 3D - [ ] Escrever os textos";

  it("never shows the task list as the note", () => {
    const messages = [said("1", "Continuo de onde parei."), said("2", list, "plan"), said("3", list)];
    const live = extractLiveActivity(messages, new Set(), "");
    expect(live.summary).toBe("Continuo de onde parei.");
    expect(live.updates).toEqual(["Continuo de onde parei."]);
    expect(live.tasks).toEqual([
      { text: "Criar a química", status: "completed" },
      { text: "Mostrar em 3D", status: "inProgress" },
      { text: "Escrever os textos", status: "pending" },
    ]);
    expect(extractLiveActivity([], new Set(), list).summary).toBe("");
  });

  it("keeps the whole message and separates a list written inside it", () => {
    const long = "Conferi o relevo e o mar no aplicativo aberto. ".repeat(12).trim();
    expect(extractLiveActivity([said("1", long)], new Set(), "").summary).toBe(long);
    const mixed = `Os mares funcionam.\n\nTarefas:\n1. [x] Mares\n2. [ ] Gelo\n\nAgora vou ao gelo.`;
    expect(extractLiveActivity([said("1", mixed)], new Set(), "").summary).toBe(
      "Os mares funcionam.\n\nAgora vou ao gelo.",
    );
    const formatted = "## Plano\n\n| Recurso | Ganho |\n|---|---|\n| Mapa | Busca |\n\n- Tempo\n- Mundos";
    expect(extractLiveActivity([said("1", formatted)], new Set(), "").summary).toBe(formatted);
    expect(plainMarkdownPreview(formatted)).toBe("Plano. Mapa: Busca. Tempo. Mundos.");
  });
});

describe("background task output of Antigravity", () => {
  const said = (id: string, text: string) => ({ id, author: "assistant", text });
  const raw = (output: string) =>
    `\n\n\nSubject: Background task completed\nTask ID: a9db7339/task-49\nExit code: 0\nOutput:\n${output}`;
  const tests = raw("=== TIPOS ===\n\n> tsc --noEmit\n\n Test Files  1 failed | 109 passed (110)\n\nunit_exit=1\n");
  const done = "Um comando em segundo plano terminou. Conferindo o resultado.";

  it("shows one short line instead of the raw output", () => {
    expect(extractLiveActivity([said("1", tests)], new Set(), "").updates).toEqual([done]);
    expect(extractLiveActivity([], new Set(), tests).summary).toBe(done);
    const messages = [said("1", tests), said("2", "Os testes passaram."), said("3", tests)];
    expect(extractLiveActivity(messages, new Set(), "").updates).toEqual(["Os testes passaram.", done]);
  });

  it("keeps what the agent wrote after the raw output", () => {
    const written = "A Roleta em inglês passou com os textos corretos. Vou conferir as fotos.\n\n- Navia VI\n- Ratum I";
    const text = raw(`ROLETA_EN: {"titulo":"Chaos Roulette"}\n}\n\n${written}`);
    expect(extractLiveActivity([said("1", text)], new Set(), "").updates).toEqual([written]);
  });

  it("leaves a message that only mentions a task as it is", () => {
    const text = "O comando terminou.\n\nSubject: Background task completed\nTask ID: 1";
    expect(extractLiveActivity([said("1", text)], new Set(), "").summary).toBe(text);
  });
});

describe("reasoning leaked by Antigravity", () => {
  const said = (id: string, text: string) => ({ id, author: "assistant", text });
  const leaked =
    'Testing in progress... (Actually, instruction says: "When nothing needs a user-facing answer, end without text or a placeholder." Let me output empty/minimal? Wait: I can\'t send an empty text if the API requires content, or maybe I can just end turn silently? Wait: the user prompt says: "Enquanto o script roda, espere o comando terminar sem comentar e sem ficar consultando o andamento." So I MUST NOT comment! Let\'s emit empty';

  it("keeps the last real update instead of the reasoning", () => {
    const messages = [said("1", "Vou medir as catástrofes."), said("2", leaked)];
    expect(extractLiveActivity(messages, new Set(), leaked).updates).toEqual(["Vou medir as catástrofes."]);
    const mixed = `${leaked}\n\nOs testes passaram.`;
    expect(extractLiveActivity([said("1", mixed)], new Set(), "").summary).toBe("Os testes passaram.");
  });

  it("shows a short line when there is nothing else to show", () => {
    expect(extractLiveActivity([said("1", leaked)], new Set(), leaked).summary).toBe(
      "Trabalho em andamento. Aguardando o próximo resultado.",
    );
  });

  it("keeps a quoted English error and a plain English update", () => {
    for (const text of [
      'O teste falhou com "Actually, let me retry: the file is not there" no arquivo de log. Vou corrigir a espera do menu e rodar de novo.',
      "The build is ready and the tests passed.",
    ])
      expect(extractLiveActivity([said("1", text)], new Set(), "").summary).toBe(text);
  });
});

describe("createOpenBotLiveBridge", () => {
  it("removes the agent of a side answer and keeps the agent of a stage", async () => {
    const { service, folders, deletedAgents } = createFakeEnvironment();
    const bridge = createOpenBotLiveBridge(service, folders);
    const turn = (disposable: boolean) =>
      bridge.runIsolatedProviderTurn({
        jobId: "job_test",
        role: "plan",
        providerId: "codex",
        projectName: "Demo",
        projectPath: "C:\\demo",
        disposable,
        prompt: "Pergunta",
        signal: new AbortController().signal,
      });
    await turn(false);
    expect(deletedAgents).toEqual([]);
    const answer = await turn(true);
    expect(answer.replyText.length).toBeGreaterThan(0);
    expect(deletedAgents).toEqual([answer.agentId]);
  });

  it.runIf(process.platform === "win32")(
    "blocks Antigravity and Claude when TunaBotConfine.exe is unavailable on Windows",
    async () => {
      const previous = process.env.TUNABOT_CONFINE_HELPER;
      process.env.TUNABOT_CONFINE_HELPER = "C:\\__missing_tunabot_confine__\\TunaBotConfine.exe";
      try {
        const { service, folders, callOrder, sentPrompts } = createFakeEnvironment();
        const bridge = createOpenBotLiveBridge(service, folders);
        await expect(
          bridge.runIsolatedProviderTurn({
            jobId: "job_test",
            role: "review",
            providerId: "antigravity",
            projectName: "Demo",
            projectPath: "C:\\demo",
            protectedWorkspace: true,
            prompt: "Revisão",
            signal: new AbortController().signal,
          }),
        ).rejects.toThrow(/TunaBotConfine\.exe/u);
        await expect(
          bridge.runIsolatedProviderTurn({
            jobId: "job_test",
            role: "implement",
            providerId: "claude",
            projectName: "Demo",
            projectPath: "C:\\demo",
            protectedWorkspace: true,
            prompt: "Implementação",
            signal: new AbortController().signal,
          }),
        ).rejects.toThrow(/TunaBotConfine\.exe/u);
        await expect(
          bridge.runIsolatedProviderTurn({
            jobId: "job_test",
            role: "plan",
            providerId: "codex",
            projectName: "Demo",
            projectPath: "C:\\demo",
            protectedWorkspace: true,
            prompt: "Planejamento",
            signal: new AbortController().signal,
          }),
        ).rejects.toThrow(/TunaBotConfine\.exe/u);
        expect(sentPrompts).toEqual([]);
        expect(callOrder).toEqual([]);
      } finally {
        if (previous === undefined) delete process.env.TUNABOT_CONFINE_HELPER;
        else process.env.TUNABOT_CONFINE_HELPER = previous;
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "allows Antigravity with workspace access when TunaBotConfine.exe is available on Windows",
    async () => {
      const { service, folders, callOrder, updatedInputs, sentPrompts } = createFakeEnvironment();
      const bridge = createOpenBotLiveBridge(service, folders);
      const result = await bridge.runIsolatedProviderTurn({
        jobId: "job_test_confined",
        role: "review",
        providerId: "antigravity",
        projectName: "Demo",
        projectPath: "C:\\demo",
        protectedWorkspace: true,
        prompt: "Revisão isolada",
        signal: new AbortController().signal,
      });
      expect(result.agentId).toBe("agent_1");
      expect(updatedInputs[0]?.access).toBe("workspace");
      expect(callOrder).toContain("folders.addTaskFolder:agent_1:C:\\demo");
      expect(sentPrompts).toEqual([{ agentId: "agent_1", text: "Revisão isolada" }]);
    },
  );

  it("creates an agent profile, binds the folder first, and sends the prompt without empty initialMessage", async () => {
    const { service, folders, callOrder, sentPrompts } = createFakeEnvironment();
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    const result = await bridge.runIsolatedProviderTurn({
      jobId: "job_1234567890",
      role: "plan",
      providerId: "codex",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Valida a versão do projeto de exemplo.",
      signal: controller.signal,
    });

    expect(result.agentId).toBe("agent_1");
    expect(result.replyText).toContain("Versão validada com sucesso");
    expect(callOrder).toEqual(["createAgentProfile", "folders.add:agent_1:C:\\temp\\sample-app", "sendMessage"]);
    expect(sentPrompts).toEqual([{ agentId: "agent_1", text: "Valida a versão do projeto de exemplo." }]);
  });

  it("reuses existing agent without recreating profile or re-adding folder", async () => {
    const { service, folders, callOrder } = createFakeEnvironment();
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    const first = await bridge.runIsolatedProviderTurn({
      jobId: "job_1234567890",
      role: "plan",
      providerId: "codex",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Primeiro pedido.",
      signal: controller.signal,
    });

    callOrder.length = 0;

    const second = await bridge.runIsolatedProviderTurn({
      jobId: "job_1234567890",
      role: "plan",
      providerId: "codex",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      existingAgentId: first.agentId,
      prompt: "Segundo pedido.",
      signal: controller.signal,
    });

    expect(second.agentId).toBe(first.agentId);
    expect(callOrder).toEqual(["sendMessage"]);
  });

  it("fails clearly and deletes the freshly created agent when the project folder cannot be attached", async () => {
    const { service, folders, deletedAgents } = createFakeEnvironment({ folderOutcome: "refused" });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_1234567890",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\missing-folder",
        prompt: "Valida a versão.",
        signal: controller.signal,
      }),
    ).rejects.toThrow("Não foi possível vincular a pasta");
    expect(deletedAgents).toEqual(["agent_1"]);
  });

  it("ends the turn with the real reason when the agent cannot start", async () => {
    const { service, folders } = createFakeEnvironment({ startFailure: "Isolamento bloqueado: pasta do sistema." });
    const bridge = createOpenBotLiveBridge(service, folders);

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_1234567890",
        role: "implement",
        providerId: "claude",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Estuda o projeto.",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Isolamento bloqueado: pasta do sistema.");
  });

  it("surfaces agent error details when a live turn fails for a generic reason", async () => {
    const { service, folders } = createFakeEnvironment({
      turnStatus: "failed",
      errorMessage: "Connection reset by peer",
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_1234567890",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Valida a versão.",
        signal: controller.signal,
      }),
    ).rejects.toThrow("Connection reset by peer");
  });

  it("translates quota exhaustion errors reported as failed turns into a clear Portuguese message", async () => {
    const { service, folders } = createFakeEnvironment({
      turnStatus: "failed",
      errorMessage: "Quota exceeded for provider",
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_1234567890",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Valida a versão.",
        signal: controller.signal,
      }),
    ).rejects.toThrow(/Sem franquia disponível em GPT \(Codex\) no momento.*Claude Code ou Antigravity/u);
  });

  it("explains interrupted requeued usage-limit turns, includes reset window, cancels queued delivery, and keeps the agent to continue later", async () => {
    const resetsAt = Math.floor(Date.now() / 1_000) + 90 * 60;
    const { service, folders, cancelledDeliveries, deletedAgents } = createFakeEnvironment({
      turnStatus: "interrupted",
      failureCause: "usage_limit",
      requeueOnTurnEnd: true,
      usage: {
        limits: [
          {
            id: "codex",
            primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
            secondary: { usedPercent: 36, windowDurationMins: 10080, resetsAt: resetsAt + 86_400 },
          },
        ],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    let caught: Error | null = null;
    try {
      await bridge.runIsolatedProviderTurn({
        jobId: "job_quota_1",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Qual a última versão?",
        signal: controller.signal,
      });
    } catch (error) {
      caught = error instanceof Error ? error : new Error(String(error));
    }

    expect(caught?.message).toContain("Sem franquia disponível em GPT (Codex) no momento");
    expect(caught?.message).toContain("janela de 5h esgotada");
    expect(caught?.message).toMatch(/renova em 1h (?:29|30)m/u);
    expect(caught?.message).not.toContain("status interrupted");
    expect(cancelledDeliveries).toEqual([{ agentId: "agent_1", deliveryId: "del_1" }]);
    expect(deletedAgents).toEqual([]);
    expect(caught).toMatchObject({ agentId: "agent_1", early: false });
  });

  it("captures usage-limit-reached emitted shortly after turn-completed interrupted", async () => {
    const resetsAt = Math.floor(Date.now() / 1_000) + 25 * 60;
    const { service, folders } = createFakeEnvironment({
      turnStatus: "interrupted",
      requeueOnTurnEnd: true,
      emitUsageLimitAfterMs: { delayMs: 25, resetsAt, provider: "codex" },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_quota_late",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Qual a última versão?",
        signal: controller.signal,
      }),
    ).rejects.toThrow(/Sem franquia disponível em GPT \(Codex\) no momento \(renova em (?:24|25) min\)/u);
  });

  it("fails immediately without creating an agent or sending when the runtime snapshot already marks the model usage-limited", async () => {
    const resetsAt = Math.floor(Date.now() / 1_000) + 45 * 60;
    const { service, folders, callOrder } = createFakeEnvironment({
      runtimeSnapshot: {
        usageLimitedModels: [{ provider: "codex", model: "gpt-6.3-astra" }],
      },
      usage: {
        limits: [
          {
            id: "codex",
            primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
            secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: resetsAt + 86_400 },
          },
        ],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_preflight",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Planejar.",
        signal: controller.signal,
      }),
    ).rejects.toThrow(/Sem franquia disponível em GPT \(Codex\) no momento.*janela de 5h esgotada/u);
    expect(callOrder).toEqual([]);
  });

  it("cancels queued delivery without deleting a reused agent when a subsequent turn hits usage limit", async () => {
    const resetsAt = Math.floor(Date.now() / 1_000) + 60 * 60;
    const { service, folders, cancelledDeliveries, deletedAgents } = createFakeEnvironment({
      turnStatus: "interrupted",
      failureCause: "usage_limit",
      requeueOnTurnEnd: true,
      failOnlyOnSendIndex: 2,
      usage: {
        limits: [
          {
            id: "codex",
            primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
            secondary: null,
          },
        ],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    const first = await bridge.runIsolatedProviderTurn({
      jobId: "job_reuse_quota",
      role: "plan",
      providerId: "codex",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Primeiro pedido.",
      signal: controller.signal,
    });

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_reuse_quota",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        existingAgentId: first.agentId,
        prompt: "Segundo pedido.",
        signal: controller.signal,
      }),
    ).rejects.toThrow("Sem franquia disponível em GPT (Codex)");

    expect(cancelledDeliveries).toEqual([{ agentId: "agent_1", deliveryId: "del_2" }]);
    expect(deletedAgents).toEqual([]);
  });

  it("does not misclassify an Antigravity Gemini interruption as quota exhaustion when only Claude and GPT models are at 0%", async () => {
    const resetsAt = Math.floor(Date.now() / 1_000) + 60 * 60;
    const { service, folders } = createFakeEnvironment({
      turnStatus: "interrupted",
      requeueOnTurnEnd: true,
      usage: {
        limits: [
          {
            id: "antigravity",
            primary: null,
            secondary: null,
            groups: [
              {
                name: "Gemini Models",
                models: ["gemini-4-neon"],
                primary: { usedPercent: 50, windowDurationMins: 300, resetsAt },
                secondary: null,
              },
              {
                name: "Claude and GPT models",
                models: ["claude-opus-5-5"],
                primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
                secondary: null,
              },
            ],
          },
        ],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_ag_interrupted",
        role: "review",
        providerId: "antigravity",
        model: "gemini-4-neon",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Revisar.",
        signal: controller.signal,
      }),
    ).rejects.toThrow("A execução de Antigravity foi interrompida antes de concluir.");
  });

  it("shows a friendly Portuguese message for non-quota interruptions and rate limits", async () => {
    const interruptedEnv = createFakeEnvironment({ turnStatus: "interrupted" });
    const interruptedBridge = createOpenBotLiveBridge(interruptedEnv.service, interruptedEnv.folders);
    await expect(
      interruptedBridge.runIsolatedProviderTurn({
        jobId: "job_int",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Oi",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("A execução de GPT (Codex) foi interrompida antes de concluir.");

    const rateEnv = createFakeEnvironment({ turnStatus: "failed", failureCause: "rate_limit" });
    const rateBridge = createOpenBotLiveBridge(rateEnv.service, rateEnv.folders);
    await expect(
      rateBridge.runIsolatedProviderTurn({
        jobId: "job_rate",
        role: "plan",
        providerId: "claude",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Oi",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Limite temporário de requisições atingido em Claude.");
    expect(rateEnv.cancelledDeliveries).toEqual([]);
  });

  it("stops immediately instead of timing out if the agent becomes usage-limited while sending", async () => {
    const resetsAt = Math.floor(Date.now() / 1_000) + 120 * 60;
    const { service, folders, cancelledDeliveries, deletedAgents } = createFakeEnvironment({
      holdOnSend: true,
      runtimeSnapshotAfterTurn: {
        usageLimits: [{ agentId: "agent_1", resetsAt }],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);

    await expect(
      bridge.runIsolatedProviderTurn({
        jobId: "job_hold_send",
        role: "plan",
        providerId: "codex",
        projectName: "SampleApp",
        projectPath: "C:\\temp\\sample-app",
        prompt: "Oi",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/Sem franquia disponível em GPT \(Codex\) no momento \(renova em (?:1h 59m|2h)\)/u);
    expect(cancelledDeliveries).toEqual([{ agentId: "agent_1", deliveryId: "del_1" }]);
    expect(deletedAgents).toEqual([]);
  });

  it("exposes available models, applies requested model/effort on creation, clamps unsupported effort, and updates reused agents", async () => {
    const { service, folders, createdInputs, updatedInputs } = createFakeEnvironment();
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    expect(bridge.getAvailableModels?.().map((model) => model.id)).toEqual([
      "gpt-6.3-astra",
      "gpt-6.1-sol",
      "claude-haiku-5-5",
      "claude-opus-5-5",
      "gemini-4-neon",
    ]);

    const first = await bridge.runIsolatedProviderTurn({
      jobId: "job_1234567890",
      role: "plan",
      providerId: "codex",
      model: "gpt-6.1-sol",
      reasoningEffort: "max",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Planejar ajuste.",
      signal: controller.signal,
    });

    expect(createdInputs[0]?.model).toBe("gpt-6.1-sol");
    expect(createdInputs[0]?.reasoningEffort).toBe("high");

    await bridge.runIsolatedProviderTurn({
      jobId: "job_1234567890",
      role: "plan",
      providerId: "codex",
      model: "gpt-6.3-astra",
      reasoningEffort: "low",
      existingAgentId: first.agentId,
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Revisar plano.",
      signal: controller.signal,
    });

    expect(updatedInputs).toHaveLength(1);
    expect(updatedInputs[0]?.model).toBe("gpt-6.3-astra");
    expect(updatedInputs[0]?.reasoningEffort).toBe("low");
  });

  it("defaults to each provider's latest flagship model and medium reasoning effort when unset", async () => {
    const { service, folders, createdInputs } = createFakeEnvironment();
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();

    await bridge.runIsolatedProviderTurn({
      jobId: "job_default_1",
      role: "plan",
      providerId: "codex",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Planejar",
      signal: controller.signal,
    });
    await bridge.runIsolatedProviderTurn({
      jobId: "job_default_1",
      role: "implement",
      providerId: "claude",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Implementar",
      signal: controller.signal,
    });
    await bridge.runIsolatedProviderTurn({
      jobId: "job_default_1",
      role: "review",
      providerId: "antigravity",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Revisar",
      signal: controller.signal,
    });

    expect(createdInputs.map((entry) => ({ model: entry.model, effort: entry.reasoningEffort }))).toEqual([
      { model: "gpt-6.3-astra", effort: "medium" },
      { model: "claude-opus-5-5", effort: "medium" },
      { model: "gemini-4-neon", effort: "medium" },
    ]);
  });

  it("ignores intermediate commentary messages when a final_answer message is present", async () => {
    const { service, folders } = createFakeEnvironment({
      assistantReplies: [
        { text: "Vou conferir a versão registrada nos arquivos.", itemType: "commentary" },
        { text: "NADA A FAZER\nA última versão local é v0.3.227.", itemType: "final_answer" },
      ],
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const result = await bridge.runIsolatedProviderTurn({
      jobId: "job_commentary_1",
      role: "plan",
      providerId: "codex",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Qual a última versão?",
      signal: new AbortController().signal,
    });
    expect(result.replyText).toBe("NADA A FAZER\nA última versão local é v0.3.227.");
  });

  it("reports runtime context tokens as fallback when turn usage records are absent", async () => {
    const { service, folders } = createFakeEnvironment({
      runtimeSnapshotAfterTurn: {
        contextStates: [
          {
            agentId: "agent_1",
            threadId: "thread_1",
            usage: {
              usedTokens: 14_250,
              windowTokens: 1_000_000,
              autoCompactAt: null,
              nativeManaged: true,
            },
            compaction: null,
          },
        ],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const result = await bridge.runIsolatedProviderTurn({
      jobId: "job_ctx_tokens_1",
      role: "implement",
      providerId: "antigravity",
      projectName: "SampleApp",
      projectPath: "C:\\temp\\sample-app",
      prompt: "Implementar módulo",
      signal: new AbortController().signal,
    });
    expect(result.usage?.newTokens).toBe(14_250);
    expect(result.usage?.providerId).toBe("antigravity");
  });

  it("reports what is left of the five hours and the week, with the renewal date", async () => {
    const { service, folders } = createFakeEnvironment({
      usage: {
        limits: [
          {
            id: "claude",
            primary: { usedPercent: 79.4, windowDurationMins: 300, resetsAt: 1_798_000_000 },
            secondary: { usedPercent: 94, windowDurationMins: 10_080, resetsAt: null },
          },
        ],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    expect(await bridge.readQuotaLeft?.("claude", null)).toEqual({
      fiveHours: { left: 21, renewsAt: new Date(1_798_000_000_000).toISOString() },
      week: { left: 6, renewsAt: null },
    });
    expect(await bridge.readQuotaLeft?.("codex", null)).toBeNull();
  });

  const work = {
    jobId: "job_pause",
    role: "implement" as const,
    providerId: "claude" as const,
    projectName: "SampleApp",
    projectPath: "C:\\temp\\sample-app",
    prompt: "Faça a etapa",
  };

  it.each([
    [0, ["claude"]],
    [97, []],
  ])("starts again when an old limit remains but only %i%% is used", async (usedPercent, returned) => {
    const { service, folders, returnedQuotas } = createFakeEnvironment({
      runtimeSnapshot: { usageLimitedModels: [{ provider: "claude", model: "claude-opus-5-5" }] },
      usage: {
        limits: [{ id: "claude", primary: { usedPercent, windowDurationMins: 300, resetsAt: null }, secondary: null }],
      },
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const turn = bridge.runIsolatedProviderTurn({ ...work, signal: new AbortController().signal });
    if (returned.length > 0) await expect(turn).resolves.toMatchObject({ agentId: "agent_1" });
    else await expect(turn).rejects.toThrow("Sem franquia disponível");
    expect(returnedQuotas).toEqual(returned);
  });

  it("really stops the agent when the job is paused", async () => {
    const { service, folders, interruptedTurns, deletedAgents, sentPrompts } = createFakeEnvironment({
      keepsWorking: true,
    });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();
    const turn = bridge.runIsolatedProviderTurn({ ...work, signal: controller.signal });
    const stopped = expect(turn).rejects.toThrow("aborted");
    await expect.poll(() => sentPrompts.length).toBe(1);
    controller.abort();
    await stopped;
    expect(interruptedTurns).toEqual([{ agentId: "agent_1", turnId: "turn_1" }]);
    expect(deletedAgents).toEqual(["agent_1"]);
  });

  describe("when the quota is about to end", () => {
    const RESET = Math.floor(Date.now() / 1_000) + 3_600;
    const used = (fiveHours: number, week = 10): AccountUsage => ({
      limits: [
        {
          id: "claude",
          primary: { usedPercent: fiveHours, windowDurationMins: 300, resetsAt: RESET },
          secondary: { usedPercent: week, windowDurationMins: 10_080, resetsAt: RESET + 86_400 },
        },
      ],
    });
    const startWork = async (options: Parameters<typeof createFakeEnvironment>[0] = {}, ignoreLowQuota = false) => {
      const env = createFakeEnvironment({ keepsWorking: true, ...options });
      const told: unknown[] = [];
      const turn = createOpenBotLiveBridge(env.service, env.folders).runIsolatedProviderTurn({
        ...work,
        ignoreLowQuota,
        signal: new AbortController().signal,
        onQuotaNotice: (notice) => told.push(notice),
      });
      const ended = turn.then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({ value: null, error }),
      );
      await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));
      const finish = (text: string) => {
        env.say("agent_1", text);
        const base = { agentId: "agent_1", threadId: "thread_1", turnId: "turn_1" };
        env.emitter.emit("event", { type: "turn-completed", ...base, status: "completed" });
      };
      const usage = (value: AccountUsage) => env.emitter.emit("event", { type: "usage-changed", usage: value });
      return { ...env, told, ended, finish, usage };
    };

    it("warns the agent once at 6% and again at 3%, and pauses with its note", async () => {
      const { usage, notices, told, ended, finish, deletedAgents } = await startWork();
      usage(used(93));
      expect(notices).toHaveLength(0);
      usage(used(94));
      usage(used(95));
      await vi.waitFor(() => expect(told).toHaveLength(1));
      usage(used(97));
      await vi.waitFor(() => expect(told).toHaveLength(2));
      expect(told).toEqual([
        { stopping: false, left: 6, week: false, delivered: true },
        { stopping: true, left: 3, week: false, delivered: true },
      ]);
      expect(notices).toHaveLength(2);
      finish(
        "PAUSA POR FRANQUIA\n\nMotor pronto. Falta a tela.\n\n**PAUSA POR FRANQUIA**\nMotor pronto. Falta a tela.",
      );
      expect((await ended).error).toMatchObject({
        early: true,
        note: "Motor pronto. Falta a tela.",
        agentId: "agent_1",
        resetsAt: RESET * 1_000,
      });
      expect(deletedAgents).toEqual([]);
    });

    it("delivers a message from the user to the agent that is working", async () => {
      const env = createFakeEnvironment({ keepsWorking: true });
      const bridge = createOpenBotLiveBridge(env.service, env.folders);
      await expect(bridge.tellWorker?.(work.jobId, "Só a parte 1.")).resolves.toBe(false);
      const controller = new AbortController();
      const turn = bridge.runIsolatedProviderTurn({ ...work, signal: controller.signal }).catch(() => null);
      await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));
      await expect.poll(() => bridge.tellWorker?.(work.jobId, "Só a parte 1.")).toBe(true);
      expect(env.notices.length).toBeGreaterThan(0);
      expect(env.interruptedTurns).toHaveLength(0);
      controller.abort();
      await turn;
    });

    it.each([
      ["antigravity", 1],
      ["claude", 0],
    ] as const)("reminds only Antigravity once when it waits for nothing (%s)", async (providerId, reminders) => {
      const env = createFakeEnvironment({ keepsWorking: true });
      const bridge = createOpenBotLiveBridge(env.service, env.folders);
      vi.useFakeTimers();
      try {
        const turn = bridge
          .runIsolatedProviderTurn({
            ...work,
            providerId,
            model: null,
            hasSavedTaskList: true,
            signal: new AbortController().signal,
          })
          .then(() => null)
          .catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(4 * 60_000);
        expect(env.sentPrompts).toHaveLength(1);
        expect(env.notices).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(2 * 60_000);
        expect(env.notices).toHaveLength(reminders);
        await vi.advanceTimersByTimeAsync(30 * 60_000);
        expect(env.notices).toHaveLength(reminders);
        expect(String(await turn)).toContain("15 minutos sem nenhuma atividade");
      } finally {
        vi.useRealTimers();
      }
    });

    it("tells a review that ran out of time to answer with what it has", async () => {
      const env = createFakeEnvironment({ keepsWorking: true });
      const bridge = createOpenBotLiveBridge(env.service, env.folders);
      const controller = new AbortController();
      vi.useFakeTimers();
      try {
        const turn = bridge
          .runIsolatedProviderTurn({ ...work, timeLimitMinutes: 3, hasSavedTaskList: true, signal: controller.signal })
          .catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(2 * 60_000);
        expect(env.notices).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(2 * 60_000);
        expect(env.notices).toHaveLength(1);
        expect(JSON.stringify(env.notices)).toContain("o tempo desta etapa acabou");
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(env.notices).toHaveLength(2);
        controller.abort();
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        await turn;
        expect(env.notices).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows what the agent asks to do and waits for the user without giving up", async () => {
      const env = createFakeEnvironment({ keepsWorking: true });
      const bridge = createOpenBotLiveBridge(env.service, env.folders);
      const seen: JobPermission[][] = [];
      let failure: unknown = null;
      const controller = new AbortController();
      const turn = bridge
        .runIsolatedProviderTurn({
          ...work,
          signal: controller.signal,
          onPermissions: (waiting) => seen.push(waiting),
        })
        .catch((error) => {
          failure = error;
        });
      await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));
      vi.useFakeTimers();
      try {
        const ask = (requestId: number) =>
          env.emitter.emit("event", {
            type: "approval",
            approval: {
              requestId,
              agentId: "agent_1",
              threadId: "thread_1",
              turnId: "turn_1",
              kind: "command",
              command: "Remove-Item -LiteralPath testes -Recurse -Force",
              cwd: null,
              reason: null,
              grantRoot: null,
              permissions: null,
            },
          });
        ask(7);
        expect(seen.at(-1)?.[0]?.title).toContain("pede permissão para apagar arquivos ou pastas");
        const id = seen.at(-1)?.[0]?.id ?? "";
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(failure).toBeNull();
        await expect(bridge.answerPermission?.(id, true)).resolves.toBe(true);
        expect(env.permissionAnswers).toEqual([{ requestId: 7, decision: "accept" }]);
        expect(seen.at(-1)).toEqual([]);
        await expect(bridge.answerPermission?.(id, true)).resolves.toBe(false);
        vi.useRealTimers();
        ask(8);
        controller.abort();
        await turn;
        expect(seen.at(-1)).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("accepts the finished work when the agent ends everything in time", async () => {
      const { usage, ended, finish } = await startWork();
      usage(used(97));
      finish("Tudo pronto e testado.");
      expect((await ended).value).toMatchObject({ replyText: "Tudo pronto e testado." });
    });

    it("pauses for the agent that cannot be warned", async () => {
      const { usage, ended, interruptedTurns, cancelledDeliveries, deletedAgents } = await startWork({
        refusesNotices: true,
      });
      usage(used(98));
      expect((await ended).error).toMatchObject({ early: true, agentId: "agent_1" });
      expect(cancelledDeliveries).toContainEqual({ agentId: "agent_1", deliveryId: "notice_1" });
      expect(interruptedTurns).toEqual([{ agentId: "agent_1", turnId: "turn_1" }]);
      expect(deletedAgents).toEqual([]);
    });

    it.each([
      [97, 5 * 60_000],
      [99, 60_000],
    ])("pauses for the agent that does not stop at %i%% used", async (percent, grace) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
      try {
        const { usage, ended, interruptedTurns } = await startWork();
        usage(used(percent));
        await vi.advanceTimersByTimeAsync(grace - 1_000);
        expect(interruptedTurns).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(2_000);
        expect((await ended).error).toMatchObject({ early: true });
        expect(interruptedTurns).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("uses smaller limits for the week", async () => {
      const { usage, told, finish, ended } = await startWork();
      usage(used(10, 96));
      usage(used(10, 97));
      await vi.waitFor(() => expect(told).toHaveLength(1));
      usage(used(10, 99));
      await vi.waitFor(() => expect(told).toHaveLength(2));
      expect(told).toEqual([
        { stopping: false, left: 3, week: true, delivered: true },
        { stopping: true, left: 1, week: true, delivered: true },
      ]);
      finish("Pronto.");
      await ended;
    });

    it("does not start with less than the minimum, but still answers a question", async () => {
      const env = createFakeEnvironment({ usage: used(98) });
      const bridge = createOpenBotLiveBridge(env.service, env.folders);
      const signal = new AbortController().signal;
      await expect(bridge.runIsolatedProviderTurn({ ...work, signal })).rejects.toMatchObject({ early: true });
      expect(env.sentPrompts).toHaveLength(0);
      await expect(bridge.runIsolatedProviderTurn({ ...work, disposable: true, signal })).resolves.toBeTruthy();
    });

    it("keeps working when the user decided to continue, and protects the next window", async () => {
      const { usage, sentPrompts, told, ended, finish } = await startWork({ usage: used(97) }, true);
      expect(sentPrompts[0]?.text).toContain("o usuário decidiu continuar mesmo assim");
      usage(used(99));
      usage(used(96));
      expect(told).toHaveLength(0);
      const next = used(97);
      usage({
        limits: next.limits.map((limit) => ({
          ...limit,
          primary: { usedPercent: 97, windowDurationMins: 300, resetsAt: RESET + 18_000 },
        })),
      });
      await vi.waitFor(() => expect(told).toHaveLength(1));
      finish("PAUSA POR FRANQUIA\nFalta a tela.");
      expect((await ended).error).toMatchObject({ early: true, note: "Falta a tela." });
    });

    it("tells the agent from the start when little is left, and ignores a window that already renewed", async () => {
      const low = await startWork({ usage: used(95) });
      expect(low.sentPrompts[0]?.text).toContain("você tem 5% da franquia de 5 horas");
      low.finish("Pronto.");
      await low.ended;
      const old = used(99);
      const renewed = await startWork({
        usage: {
          limits: old.limits.map((limit) => ({
            ...limit,
            primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 1_700_000_000 },
          })),
        },
      });
      expect(renewed.sentPrompts[0]?.text).toBe(work.prompt);
      renewed.finish("Pronto.");
      await renewed.ended;
    });
  });

  it("stops an earlier agent of the same job before a new one starts", async () => {
    const { service, folders, interruptedTurns, callOrder } = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(service, folders);
    const first = bridge.runIsolatedProviderTurn({ ...work, signal: new AbortController().signal });
    first.catch(() => undefined);
    await expect.poll(() => callOrder.includes("sendMessage")).toBe(true);
    expect(service.listAgents().every(isJobAgent)).toBe(true);
    const second = await bridge.runIsolatedProviderTurn({ ...work, signal: new AbortController().signal });
    expect(interruptedTurns).toEqual([{ agentId: "agent_1", turnId: "turn_1" }]);
    expect(second.agentId).toBe("agent_2");
  });

  it("stops the agent of another stage of the same job, but not a side answer", async () => {
    const { service, folders, interruptedTurns, callOrder } = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(service, folders);
    const first = bridge.runIsolatedProviderTurn({ ...work, signal: new AbortController().signal });
    first.catch(() => undefined);
    await expect.poll(() => callOrder.includes("sendMessage")).toBe(true);
    await bridge.runIsolatedProviderTurn({ ...work, role: "review", signal: new AbortController().signal });
    expect(interruptedTurns).toEqual([{ agentId: "agent_1", turnId: "turn_1" }]);

    const answering = createFakeEnvironment({ keepsWorking: true });
    const other = createOpenBotLiveBridge(answering.service, answering.folders);
    const controller = new AbortController();
    const answer = other.runIsolatedProviderTurn({ ...work, disposable: true, signal: controller.signal });
    answer.catch(() => undefined);
    await expect.poll(() => answering.callOrder.includes("sendMessage")).toBe(true);
    await other.runIsolatedProviderTurn({ ...work, signal: new AbortController().signal });
    expect(answering.interruptedTurns).toEqual([]);
    controller.abort();
    await answer.catch(() => undefined);
  });

  it("does not send the work when the pause arrives while the agent is being prepared", async () => {
    const { service, folders, sentPrompts, deletedAgents } = createFakeEnvironment({ keepsWorking: true });
    const controller = new AbortController();
    const bridge = createOpenBotLiveBridge(service, {
      ...folders,
      add: async (...input) => {
        controller.abort();
        return await folders.add(...input);
      },
    });
    await expect(bridge.runIsolatedProviderTurn({ ...work, signal: controller.signal })).rejects.toThrow("aborted");
    expect(sentPrompts).toEqual([]);
    expect(deletedAgents).toEqual(["agent_1"]);
  });

  it("lets the agent work while another one answers a question", async () => {
    const { service, folders, interruptedTurns, callOrder } = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(service, folders);
    const controller = new AbortController();
    const first = bridge.runIsolatedProviderTurn({ ...work, signal: controller.signal });
    first.catch(() => undefined);
    await expect.poll(() => callOrder.includes("sendMessage")).toBe(true);
    await bridge.runIsolatedProviderTurn({ ...work, disposable: true, signal: new AbortController().signal });
    expect(interruptedTurns).toEqual([]);
    controller.abort();
    await first.catch(() => undefined);
  });
});

class FakeLifecycleFailure extends Error {
  override readonly cause: unknown = undefined;
}

function lifecycleFailure(message: string): FakeLifecycleFailure {
  return new FakeLifecycleFailure(message);
}

describe("agent thinking", () => {
  const message = (id: string, text: string) => ({ id, text, author: "assistant", itemType: "commentary" });
  const english = "Initial directory state must be inspected via repository status and recent commit history.";
  const portuguese = "Verificação prévia do histórico indica conclusão das etapas anteriores.";

  it("never shows the agent's thinking, in any language, from the first thought of the turn", () => {
    const messages = [
      message("turno:thought", `${english}\n\n${portuguese}`),
      message("turno:message", "Vou retomar a etapa e conferir o que já está pronto."),
      message("turno:thought:1", portuguese),
    ];
    expect(extractLiveActivity(messages, new Set(), portuguese).updates).toEqual([
      "Vou retomar a etapa e conferir o que já está pronto.",
    ]);
  });

  it("shows the waiting text while the agent has only been thinking", () => {
    const messages = [message("turno:thought", `${english}\n\n${portuguese}`)];
    for (const latest of [english, portuguese])
      expect(extractLiveActivity(messages, new Set(), latest).updates).toEqual([AGENT_WAITING]);
    expect(extractLiveActivity(messages, new Set(), "Lendo os arquivos").summary).toBe("Lendo os arquivos");
  });
});

describe("automatic task list nudge", () => {
  const baseWork = {
    jobId: "job_task_nudge",
    role: "implement" as const,
    projectName: "SampleApp",
    projectPath: "C:\\temp\\sample-app",
    prompt: "Implemente a etapa.",
  };

  it.each(["antigravity", "claude", "codex"] as const)(
    "nudges %s at 60s and again 2 minutes later when no task list arrives, then stops at 2",
    async (providerId) => {
      const env = createFakeEnvironment({ keepsWorking: true });
      const bridge = createOpenBotLiveBridge(env.service, env.folders);
      const controller = new AbortController();
      vi.useFakeTimers();
      try {
        const turn = bridge
          .runIsolatedProviderTurn({ ...baseWork, providerId, model: null, signal: controller.signal })
          .catch(() => null);
        await vi.advanceTimersByTimeAsync(59_000);
        expect(env.notices).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(env.notices).toHaveLength(1);
        expect(env.notices[0]).toContain("- [x] pronto");
        expect(env.notices[0]).toContain("- [~] em andamento");
        expect(env.notices[0]).toContain("- [ ] falta");
        expect(env.notices[0]).toContain("Tarefa 2: pronta");
        expect(env.notices[0]).toContain("Tarefa 3: em andamento");
        expect(env.notices[0]).toContain("sem esperar resposta");
        expect(env.interruptedTurns).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(118_000);
        expect(env.notices).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(env.notices).toHaveLength(2);
        expect(env.notices[1]).toBe(env.notices[0]);

        await vi.advanceTimersByTimeAsync(4 * 60_000);
        expect(env.notices.filter((text) => text.includes("lista de tarefas"))).toHaveLength(2);
        expect(env.interruptedTurns).toHaveLength(0);

        controller.abort();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await turn;
        expect(env.notices.filter((text) => text.includes("lista de tarefas"))).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("does not nudge when a task list already arrived and stops after the first nudge if it arrives later", async () => {
    const firstEnv = createFakeEnvironment({ keepsWorking: true });
    const firstBridge = createOpenBotLiveBridge(firstEnv.service, firstEnv.folders);
    const firstController = new AbortController();
    vi.useFakeTimers();
    try {
      const turn = firstBridge
        .runIsolatedProviderTurn({
          ...baseWork,
          providerId: "antigravity",
          model: null,
          signal: firstController.signal,
        })
        .catch(() => null);
      await vi.advanceTimersByTimeAsync(10_000);
      firstEnv.say("agent_1", "- [~] Ler código\n- [ ] Rodar testes");
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(firstEnv.notices).toHaveLength(0);
      firstController.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await turn;
    } finally {
      vi.useRealTimers();
    }

    const secondEnv = createFakeEnvironment({ keepsWorking: true });
    const secondBridge = createOpenBotLiveBridge(secondEnv.service, secondEnv.folders);
    const secondController = new AbortController();
    vi.useFakeTimers();
    try {
      const turn = secondBridge
        .runIsolatedProviderTurn({
          ...baseWork,
          providerId: "codex",
          model: null,
          signal: secondController.signal,
        })
        .catch(() => null);
      await vi.advanceTimersByTimeAsync(61_000);
      expect(secondEnv.notices).toHaveLength(1);
      secondEnv.say("agent_1", "- [x] Ler código\n- [~] Rodar testes");
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(secondEnv.notices).toHaveLength(1);
      secondController.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await turn;
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not nudge when the stage already has a saved task list or when the turn is disposable", async () => {
    for (const extra of [{ hasSavedTaskList: true }, { disposable: true }] as const) {
      const env = createFakeEnvironment({ keepsWorking: true });
      const bridge = createOpenBotLiveBridge(env.service, env.folders);
      const controller = new AbortController();
      vi.useFakeTimers();
      try {
        const turn = bridge
          .runIsolatedProviderTurn({
            ...baseWork,
            providerId: "antigravity",
            model: null,
            ...extra,
            signal: controller.signal,
          })
          .catch(() => null);
        await vi.advanceTimersByTimeAsync(4 * 60_000);
        expect(env.notices).toHaveLength(0);
        controller.abort();
        await vi.advanceTimersByTimeAsync(1_000);
        await turn;
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("does not nudge while waiting on user permission or when pause was requested", async () => {
    const permissionEnv = createFakeEnvironment({ keepsWorking: true });
    const permissionBridge = createOpenBotLiveBridge(permissionEnv.service, permissionEnv.folders);
    const permissionController = new AbortController();
    vi.useFakeTimers();
    try {
      const turn = permissionBridge
        .runIsolatedProviderTurn({
          ...baseWork,
          providerId: "antigravity",
          model: null,
          signal: permissionController.signal,
        })
        .catch(() => null);
      await vi.advanceTimersByTimeAsync(10_000);
      permissionEnv.emitter.emit("event", {
        type: "approval",
        approval: {
          requestId: 42,
          agentId: "agent_1",
          threadId: "thread_1",
          turnId: "turn_1",
          kind: "command",
          command: "Remove-Item -LiteralPath pasta -Recurse -Force",
          cwd: null,
          reason: null,
          grantRoot: null,
          permissions: null,
        },
      });
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(permissionEnv.notices).toHaveLength(0);
      permissionController.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await turn;
    } finally {
      vi.useRealTimers();
    }

    const pauseEnv = createFakeEnvironment({ keepsWorking: true });
    const pauseBridge = createOpenBotLiveBridge(pauseEnv.service, pauseEnv.folders);
    const pauseController = new AbortController();
    let pauseRequested = false;
    vi.useFakeTimers();
    try {
      const turn = pauseBridge
        .runIsolatedProviderTurn({
          ...baseWork,
          providerId: "antigravity",
          model: null,
          isPauseRequested: () => pauseRequested,
          signal: pauseController.signal,
        })
        .catch(() => null);
      await vi.advanceTimersByTimeAsync(30_000);
      pauseRequested = true;
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(pauseEnv.notices).toHaveLength(0);
      pauseController.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await turn;
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the nudge timers when the turn ends before the first nudge", async () => {
    const env = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    vi.useFakeTimers();
    try {
      const turn = bridge.runIsolatedProviderTurn({
        ...baseWork,
        providerId: "antigravity",
        model: null,
        signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(20_000);
      env.say("agent_1", "Etapa concluída.");
      env.emitter.emit("event", {
        type: "turn-completed",
        agentId: "agent_1",
        threadId: "thread_1",
        turnId: "turn_1",
        status: "completed",
      });
      await turn;
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(env.notices).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries every 30s while paused, nudges up to 2 times after cancel, and stops if the turn ends during pause", async () => {
    const cancelledEnv = createFakeEnvironment({ keepsWorking: true });
    const cancelledBridge = createOpenBotLiveBridge(cancelledEnv.service, cancelledEnv.folders);
    const cancelledController = new AbortController();
    let pauseRequested = false;
    vi.useFakeTimers();
    try {
      const turn = cancelledBridge
        .runIsolatedProviderTurn({
          ...baseWork,
          providerId: "antigravity",
          model: null,
          isPauseRequested: () => pauseRequested,
          signal: cancelledController.signal,
        })
        .catch(() => null);
      await vi.advanceTimersByTimeAsync(30_000);
      pauseRequested = true;
      await vi.advanceTimersByTimeAsync(45_000);
      expect(cancelledEnv.notices).toHaveLength(0);

      pauseRequested = false;
      await vi.advanceTimersByTimeAsync(14_000);
      expect(cancelledEnv.notices).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(cancelledEnv.notices).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(118_000);
      expect(cancelledEnv.notices).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(cancelledEnv.notices).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(cancelledEnv.notices.filter((text) => text.includes("lista de tarefas"))).toHaveLength(2);

      cancelledController.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await turn;
    } finally {
      vi.useRealTimers();
    }

    const endedEnv = createFakeEnvironment({ keepsWorking: true });
    const endedBridge = createOpenBotLiveBridge(endedEnv.service, endedEnv.folders);
    let endedPaused = false;
    vi.useFakeTimers();
    try {
      const turn = endedBridge.runIsolatedProviderTurn({
        ...baseWork,
        providerId: "codex",
        model: null,
        isPauseRequested: () => endedPaused,
        signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(30_000);
      endedPaused = true;
      await vi.advanceTimersByTimeAsync(45_000);
      expect(endedEnv.notices).toHaveLength(0);

      endedEnv.say("agent_1", "Etapa concluída durante a pausa.");
      endedEnv.emitter.emit("event", {
        type: "turn-completed",
        agentId: "agent_1",
        threadId: "thread_1",
        turnId: "turn_1",
        status: "completed",
      });
      await turn;
      endedPaused = false;
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(endedEnv.notices).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers the nudge by 30s if pause is requested while reading the conversation", async () => {
    const env = createFakeEnvironment({ keepsWorking: true });
    const readOriginal = env.service.readConversation;
    let holdRead = false;
    const pendingReads: Array<() => void> = [];
    env.service.readConversation = (agentId) => {
      if (!holdRead) return readOriginal(agentId);
      return Effect.promise(
        () =>
          new Promise<ConversationSnapshot>((resolve) => {
            pendingReads.push(() => {
              void Effect.runPromise(readOriginal(agentId)).then(resolve);
            });
          }),
      );
    };
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    const controller = new AbortController();
    let pauseRequested = false;
    vi.useFakeTimers();
    try {
      const turn = bridge
        .runIsolatedProviderTurn({
          ...baseWork,
          providerId: "claude",
          model: null,
          isPauseRequested: () => pauseRequested,
          signal: controller.signal,
        })
        .catch(() => null);
      await vi.advanceTimersByTimeAsync(59_000);
      holdRead = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(pendingReads.length).toBeGreaterThan(0);
      pauseRequested = true;
      holdRead = false;
      for (const release of pendingReads.splice(0)) release();
      await vi.advanceTimersByTimeAsync(0);
      expect(env.notices).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(env.notices).toHaveLength(0);

      pauseRequested = false;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(env.notices).toHaveLength(1);

      controller.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await turn;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("automatic agent permission approval", () => {
  const baseWork = {
    jobId: "job_auto_perm",
    role: "implement" as const,
    providerId: "codex" as const,
    projectName: "SampleApp",
    projectPath: "C:\\temp\\sample-app",
    protectedWorkspace: true,
    hasSavedTaskList: true,
    prompt: "Execute a tarefa.",
  };

  const emitApproval = (
    env: ReturnType<typeof createFakeEnvironment>,
    overrides: Partial<Extract<AgentEvent, { type: "approval" }>["approval"]>,
  ) =>
    env.emitter.emit("event", {
      type: "approval",
      approval: {
        requestId: 100,
        agentId: "agent_1",
        threadId: "thread_1",
        turnId: "turn_1",
        kind: "command",
        command: "npm test",
        cwd: "C:\\temp\\sample-app",
        reason: null,
        grantRoot: null,
        permissions: null,
        ...overrides,
      },
    });

  it("accepts commands, deletions, file changes inside project, and require_escalated without showing a card when enabled and isolated", async () => {
    const env = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    const seenCards: JobPermission[][] = [];
    const logged: Array<{ allow: boolean; title: string; detail: string | null }> = [];
    const controller = new AbortController();
    const turn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        isAutoApproveEnabled: () => true,
        onPermissions: (waiting) => seenCards.push(waiting),
        onAutoPermission: (entry) => logged.push(entry),
        signal: controller.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));

    emitApproval(env, { requestId: 1, kind: "command", command: "npm run build" });
    emitApproval(env, { requestId: 2, kind: "command", command: "Remove-Item -LiteralPath dist -Recurse -Force" });
    emitApproval(env, {
      requestId: 3,
      kind: "command",
      command: "start app.exe",
      reason: "require_escalated: precisa abrir o aplicativo para validar",
    });
    emitApproval(env, {
      requestId: 4,
      kind: "file-change",
      command: null,
      grantRoot: "C:\\temp\\sample-app\\src\\index.ts",
    });

    await vi.waitFor(() => expect(logged).toHaveLength(4));
    expect(env.permissionAnswers).toEqual([
      { requestId: 1, decision: "accept" },
      { requestId: 2, decision: "accept" },
      { requestId: 3, decision: "accept" },
      { requestId: 4, decision: "accept" },
    ]);
    expect(seenCards).toEqual([]);
    expect(logged.every((entry) => entry.allow)).toBe(true);
    expect(logged[1]?.detail).toContain("Remove-Item");
    expect(logged[2]?.detail).toContain("start app.exe");

    controller.abort();
    await turn;
  });

  it("declines requests for folders outside the project without showing a card and steers the agent back inside", async () => {
    const env = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    const seenCards: JobPermission[][] = [];
    const logged: Array<{ allow: boolean; title: string; detail: string | null }> = [];
    const controller = new AbortController();
    const turn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        isAutoApproveEnabled: () => true,
        onPermissions: (waiting) => seenCards.push(waiting),
        onAutoPermission: (entry) => logged.push(entry),
        signal: controller.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));

    emitApproval(env, {
      requestId: 10,
      kind: "file-change",
      command: null,
      grantRoot: "C:\\temp\\other-project\\secret.txt",
    });
    emitApproval(env, {
      requestId: 11,
      kind: "permissions",
      command: null,
      permissions: { fileSystem: { read: ["C:\\temp\\sample-app-2"], write: [] }, network: false },
    });

    await vi.waitFor(() => expect(env.permissionAnswers).toHaveLength(2));
    expect(env.permissionAnswers).toEqual([
      { requestId: 10, decision: "decline" },
      { requestId: 11, decision: "decline" },
    ]);
    await vi.waitFor(() => expect(env.notices).toHaveLength(2));
    expect(env.notices[0]).toContain("fora do projeto");
    expect(env.notices[0]).toContain("dentro da pasta do projeto");
    expect(seenCards).toEqual([]);
    expect(logged).toHaveLength(2);
    expect(logged.every((entry) => !entry.allow)).toBe(true);

    controller.abort();
    await turn;
  });

  it("shows the normal card with the reason when enabled but isolation is not active", async () => {
    const env = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    const seenCards: JobPermission[][] = [];
    const controller = new AbortController();
    const turn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        protectedWorkspace: false,
        isAutoApproveEnabled: () => true,
        onPermissions: (waiting) => seenCards.push(waiting),
        signal: controller.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));

    emitApproval(env, { requestId: 20, kind: "command", command: "npm test" });
    await vi.waitFor(() => expect(seenCards.at(-1)?.length).toBe(1));
    expect(env.permissionAnswers).toEqual([]);
    expect(seenCards.at(-1)?.[0]?.reason).toContain("isolamento");

    controller.abort();
    await turn;
  });

  it("retries once when automatic response fails, and shows the card if it fails a second time", async () => {
    const env = createFakeEnvironment({ keepsWorking: true });
    const originalRespond = env.service.respondToApproval;
    const failuresLeft = new Map<string | number, number>([
      [30, 1],
      [31, 2],
    ]);
    let calls = 0;
    env.service.respondToApproval = (input) => {
      calls += 1;
      const left = failuresLeft.get(input.requestId) ?? 0;
      if (left > 0) {
        failuresLeft.set(input.requestId, left - 1);
        return Effect.die(new Error("RPC failure"));
      }
      return originalRespond(input);
    };
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    const seenCards: JobPermission[][] = [];
    const controller = new AbortController();
    const turn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        isAutoApproveEnabled: () => true,
        onPermissions: (waiting) => seenCards.push(waiting),
        signal: controller.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));

    emitApproval(env, { requestId: 30, kind: "command", command: "npm test" });
    await vi.waitFor(() => expect(env.permissionAnswers).toEqual([{ requestId: 30, decision: "accept" }]));
    expect(calls).toBe(2);
    expect(seenCards).toEqual([]);

    emitApproval(env, { requestId: 31, kind: "command", command: "npm run lint" });
    await vi.waitFor(() => expect(seenCards.at(-1)?.length).toBe(1));
    expect(calls).toBe(4);
    expect(seenCards.at(-1)?.[0]?.detail).toBe("npm run lint");
    expect(seenCards.at(-1)?.[0]?.reason).toContain("Não foi possível responder automaticamente");

    controller.abort();
    await turn;
  });

  it("asks as before when disabled and always declines in disposable turns even when enabled", async () => {
    const offEnv = createFakeEnvironment({ keepsWorking: true });
    const offBridge = createOpenBotLiveBridge(offEnv.service, offEnv.folders);
    const offCards: JobPermission[][] = [];
    const offController = new AbortController();
    const offTurn = offBridge
      .runIsolatedProviderTurn({
        ...baseWork,
        isAutoApproveEnabled: () => false,
        onPermissions: (waiting) => offCards.push(waiting),
        signal: offController.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(offEnv.sentPrompts).toHaveLength(1));

    emitApproval(offEnv, { requestId: 40, kind: "command", command: "npm test" });
    await vi.waitFor(() => expect(offCards.at(-1)?.length).toBe(1));
    expect(offEnv.permissionAnswers).toEqual([]);
    expect(offCards.at(-1)?.[0]?.reason).toBeUndefined();
    offController.abort();
    await offTurn;

    const dispEnv = createFakeEnvironment({ keepsWorking: true });
    const dispBridge = createOpenBotLiveBridge(dispEnv.service, dispEnv.folders);
    const dispCards: JobPermission[][] = [];
    const dispController = new AbortController();
    const dispTurn = dispBridge
      .runIsolatedProviderTurn({
        ...baseWork,
        disposable: true,
        isAutoApproveEnabled: () => true,
        onPermissions: (waiting) => dispCards.push(waiting),
        signal: dispController.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(dispEnv.sentPrompts).toHaveLength(1));

    emitApproval(dispEnv, { requestId: 41, kind: "command", command: "npm test" });
    await vi.waitFor(() => expect(dispEnv.permissionAnswers).toEqual([{ requestId: 41, decision: "decline" }]));
    expect(dispCards).toEqual([]);
    dispController.abort();
    await dispTurn;
  });

  it("applies the same rules to waiting permissions when clicking always-allow: clicked accepted, inside accepted, outside declined and steered, unisolated kept with reason", async () => {
    const env = createFakeEnvironment({ keepsAllWorking: true });
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    let autoApprove = false;
    const isolatedCards: JobPermission[][] = [];
    const unisolatedCards: JobPermission[][] = [];
    const logged: Array<{ allow: boolean; title: string; detail: string | null }> = [];
    const isolatedController = new AbortController();
    const unisolatedController = new AbortController();

    const isolatedTurn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        jobId: "job_isolated",
        isAutoApproveEnabled: () => autoApprove,
        onPermissions: (waiting) => isolatedCards.push(waiting),
        onAutoPermission: (entry) => logged.push(entry),
        signal: isolatedController.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));

    const unisolatedTurn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        jobId: "job_unisolated",
        protectedWorkspace: false,
        isAutoApproveEnabled: () => autoApprove,
        onPermissions: (waiting) => unisolatedCards.push(waiting),
        onAutoPermission: (entry) => logged.push(entry),
        signal: unisolatedController.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(2));

    emitApproval(env, { requestId: 50, agentId: "agent_1", kind: "command", command: "npm test" });
    emitApproval(env, { requestId: 51, agentId: "agent_1", kind: "command", command: "npm run build" });
    emitApproval(env, {
      requestId: 52,
      agentId: "agent_1",
      kind: "file-change",
      command: null,
      grantRoot: "C:\\temp\\other-project\\secret.txt",
    });
    emitApproval(env, { requestId: 53, agentId: "agent_2", kind: "command", command: "npm run lint" });

    await vi.waitFor(() => expect(isolatedCards.at(-1)?.length).toBe(3));
    await vi.waitFor(() => expect(unisolatedCards.at(-1)?.length).toBe(1));
    expect(env.permissionAnswers).toEqual([]);

    const clickedId = isolatedCards.at(-1)?.[0]?.id ?? "";
    expect(await bridge.answerPermission?.(clickedId, true)).toBe(true);
    autoApprove = true;
    await bridge.reevaluateWaitingPermissions?.(clickedId);

    await vi.waitFor(() => expect(env.permissionAnswers).toHaveLength(3));
    expect(env.permissionAnswers).toEqual([
      { requestId: 50, decision: "accept" },
      { requestId: 51, decision: "accept" },
      { requestId: 52, decision: "decline" },
    ]);
    await vi.waitFor(() => expect(env.notices).toHaveLength(1));
    expect(env.notices[0]).toContain("fora do projeto");
    expect(isolatedCards.at(-1)).toEqual([]);
    expect(unisolatedCards.at(-1)).toHaveLength(1);
    expect(unisolatedCards.at(-1)?.[0]?.detail).toBe("npm run lint");
    expect(unisolatedCards.at(-1)?.[0]?.reason).toContain("isolamento");
    expect(logged).toHaveLength(2);
    expect(logged.map((entry) => entry.allow)).toEqual([true, false]);

    isolatedController.abort();
    unisolatedController.abort();
    await Promise.all([isolatedTurn, unisolatedTurn]);
  });

  it("applies the same rules to waiting permissions when enabling from settings: inside accepted, outside declined and steered, unisolated kept with reason", async () => {
    const env = createFakeEnvironment({ keepsAllWorking: true });
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    let autoApprove = false;
    const isolatedCards: JobPermission[][] = [];
    const unisolatedCards: JobPermission[][] = [];
    const logged: Array<{ allow: boolean; title: string; detail: string | null }> = [];
    const isolatedController = new AbortController();
    const unisolatedController = new AbortController();

    const isolatedTurn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        jobId: "job_settings_isolated",
        isAutoApproveEnabled: () => autoApprove,
        onPermissions: (waiting) => isolatedCards.push(waiting),
        onAutoPermission: (entry) => logged.push(entry),
        signal: isolatedController.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));

    const unisolatedTurn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        jobId: "job_settings_unisolated",
        protectedWorkspace: false,
        isAutoApproveEnabled: () => autoApprove,
        onPermissions: (waiting) => unisolatedCards.push(waiting),
        onAutoPermission: (entry) => logged.push(entry),
        signal: unisolatedController.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(2));

    emitApproval(env, { requestId: 60, agentId: "agent_1", kind: "command", command: "npm test" });
    emitApproval(env, {
      requestId: 61,
      agentId: "agent_1",
      kind: "permissions",
      command: null,
      permissions: { fileSystem: { read: [], write: ["C:\\temp\\outside-dir"] }, network: false },
    });
    emitApproval(env, { requestId: 62, agentId: "agent_2", kind: "command", command: "npm run lint" });

    await vi.waitFor(() => expect(isolatedCards.at(-1)?.length).toBe(2));
    await vi.waitFor(() => expect(unisolatedCards.at(-1)?.length).toBe(1));

    autoApprove = true;
    await bridge.reevaluateWaitingPermissions?.();

    await vi.waitFor(() => expect(env.permissionAnswers).toHaveLength(2));
    expect(env.permissionAnswers).toEqual([
      { requestId: 60, decision: "accept" },
      { requestId: 61, decision: "decline" },
    ]);
    await vi.waitFor(() => expect(env.notices).toHaveLength(1));
    expect(env.notices[0]).toContain("fora do projeto");
    expect(isolatedCards.at(-1)).toEqual([]);
    expect(unisolatedCards.at(-1)).toHaveLength(1);
    expect(unisolatedCards.at(-1)?.[0]?.detail).toBe("npm run lint");
    expect(unisolatedCards.at(-1)?.[0]?.reason).toContain("isolamento");
    expect(logged).toHaveLength(2);
    expect(logged.map((entry) => entry.allow)).toEqual([true, false]);

    isolatedController.abort();
    unisolatedController.abort();
    await Promise.all([isolatedTurn, unisolatedTurn]);
  });

  it("still accepts the clicked unisolated permission when clicking always-allow while keeping another unisolated permission on screen", async () => {
    const env = createFakeEnvironment({ keepsWorking: true });
    const bridge = createOpenBotLiveBridge(env.service, env.folders);
    let autoApprove = false;
    const cards: JobPermission[][] = [];
    const controller = new AbortController();

    const turn = bridge
      .runIsolatedProviderTurn({
        ...baseWork,
        protectedWorkspace: false,
        isAutoApproveEnabled: () => autoApprove,
        onPermissions: (waiting) => cards.push(waiting),
        signal: controller.signal,
      })
      .catch(() => null);
    await vi.waitFor(() => expect(env.sentPrompts).toHaveLength(1));

    emitApproval(env, { requestId: 70, kind: "command", command: "npm test" });
    emitApproval(env, { requestId: 71, kind: "command", command: "npm run build" });
    await vi.waitFor(() => expect(cards.at(-1)?.length).toBe(2));

    const clickedId = cards.at(-1)?.[0]?.id ?? "";
    expect(await bridge.answerPermission?.(clickedId, true)).toBe(true);
    autoApprove = true;
    await bridge.reevaluateWaitingPermissions?.(clickedId);

    expect(env.permissionAnswers).toEqual([{ requestId: 70, decision: "accept" }]);
    expect(cards.at(-1)).toHaveLength(1);
    expect(cards.at(-1)?.[0]?.detail).toBe("npm run build");
    expect(cards.at(-1)?.[0]?.reason).toContain("isolamento");

    controller.abort();
    await turn;
  });
});
