import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobLiveTask } from "@openbot/contracts/ipc";
import { afterEach, expect, it } from "vitest";
import { restoreClaudePlan } from "../agent/claude-task-store";
import { foldClaudePlanCall, newClaudePlanState } from "../agent/plan-updates";
import { continueTaskList, isLeftoverList } from "./job-task-list";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("shows the agent's current list after the app reopens, without cancelled or older tasks", () => {
  const root = mkdtempSync(join(tmpdir(), "tunabot-tarefas-"));
  roots.push(root);
  const folder = join(root, "tasks", "sessao");
  mkdirSync(folder, { recursive: true });
  const save = (id: number, subject: string, status: string, changedAt: number) => {
    const path = join(folder, `${id}.json`);
    writeFileSync(path, JSON.stringify({ id: String(id), subject, status }));
    utimesSync(path, changedAt, changedAt);
  };
  save(9, "Etapa anterior", "completed", 1_000);
  save(10, "Ler o pedido", "completed", 2_050);
  save(11, "Correção 1", "completed", 2_090);
  save(12, "Correção 2", "in_progress", 2_100);
  save(20, "Testar", "pending", 2_000);

  const state = newClaudePlanState();
  restoreClaudePlan(state, root, "sessao");
  const steps = foldClaudePlanCall(state, {
    id: "chamada",
    name: "TaskUpdate",
    input: { taskId: "12", status: "completed" },
  });
  if (!Array.isArray(steps)) throw new Error("A lista não foi recuperada.");
  const live = steps.map(({ step, status }): JobLiveTask => ({ text: step, status }));
  expect(live.map((task) => task.text)).toEqual(["Ler o pedido", "Correção 1", "Correção 2", "Testar"]);

  const saved: JobLiveTask[] = [
    { text: "Ler o pedido", status: "completed" },
    { text: "Correção 1", status: "pending" },
    { text: "Correção 2", status: "pending" },
    { text: "Tempo relativo", status: "pending" },
    { text: "Testar", status: "pending" },
  ];
  expect(continueTaskList({ tasks: saved, regrouped: null, changedByUser: true }, live)).toEqual([
    { text: "Ler o pedido", status: "completed" },
    { text: "Correção 1", status: "completed" },
    { text: "Correção 2", status: "completed" },
    { text: "Testar", status: "pending" },
  ]);
});

it("leaves out the unfinished list of an older request when the agent updates a recent task", () => {
  const root = mkdtempSync(join(tmpdir(), "tunabot-tarefas-"));
  roots.push(root);
  const folder = join(root, "tasks", "sessao");
  mkdirSync(folder, { recursive: true });
  const day = 24 * 60 * 60;
  const save = (id: number, subject: string, status: string, changedAt: number) => {
    const path = join(folder, `${id}.json`);
    writeFileSync(path, JSON.stringify({ id: String(id), subject, status }));
    utimesSync(path, changedAt, changedAt);
  };
  save(1, "Relevo antigo", "in_progress", day);
  save(2, "Marcas antigas", "pending", day);
  save(3, "Entrega seguinte", "completed", day + 9_000);
  save(4, "Preparar", "completed", 2 * day + 60);
  save(5, "Corrigir", "in_progress", 2 * day + 90);
  save(6, "Testar", "pending", 2 * day);
  const restored = (taskId: string) => {
    const state = newClaudePlanState();
    restoreClaudePlan(state, root, "sessao", { taskId, status: "in_progress" });
    return [...state.steps.values()].map((task) => task.step);
  };
  expect(restored("5")).toEqual(["Preparar", "Corrigir", "Testar"]);
  expect(restored("2")).toContain("Marcas antigas");
});

it.each(["deleted", "completed"])("keeps only the new list when the agent marks older tasks as %s", (status) => {
  const root = mkdtempSync(join(tmpdir(), "tunabot-tarefas-"));
  roots.push(root);
  const folder = join(root, "tasks", "sessao");
  mkdirSync(folder, { recursive: true });
  const day = 24 * 60 * 60;
  const save = (id: number, subject: string, state: string, changedAt: number) => {
    const path = join(folder, `${id}.json`);
    writeFileSync(path, JSON.stringify({ id: String(id), subject, status: state }));
    utimesSync(path, changedAt, changedAt);
  };
  save(1, "Pedido antigo", "completed", day);
  save(2, "Relevo antigo", "in_progress", day);
  save(3, "Marcas antigas", "pending", day);
  save(4, "Entrega antiga", "completed", day + 9_000);
  save(5, "Rodada anterior pronta", "completed", 2 * day);
  save(6, "Rodada anterior aberta", "pending", 2 * day);
  save(7, "Corrigir", "completed", 2 * day + 3_600);
  save(8, "Registrar", "in_progress", 2 * day + 3_600);
  const plan = newClaudePlanState();
  plan.steps.set("7", { step: "Corrigir", status: "completed" });
  plan.steps.set("8", { step: "Registrar", status: "inProgress" });
  const names = () => [...plan.steps.values()].map((task) => task.step);
  for (const taskId of ["2", "3", "6"]) {
    const input = { taskId, status };
    if (foldClaudePlanCall(plan, { id: `c${taskId}`, name: "TaskUpdate", input }) === "untracked") {
      restoreClaudePlan(plan, root, "sessao", input);
      foldClaudePlanCall(plan, { id: `c${taskId}`, name: "TaskUpdate", input });
    }
    save(Number(taskId), "Item antigo", "completed", 2 * day + 3_700);
    if (taskId !== "6" || status === "deleted") expect(names()).toEqual(["Corrigir", "Registrar"]);
  }
  expect(names()).not.toContain("Item antigo");
  const reopened = newClaudePlanState();
  restoreClaudePlan(reopened, root, "sessao", { taskId: "8", status: "completed" });
  expect([...reopened.steps.values()].map((task) => task.step)).toContain("Registrar");
  expect([...reopened.steps.values()].map((task) => task.step)).not.toContain("Pedido antigo");
});

it("recovers the rest of the same list when the agent adds a task before updating an older one", () => {
  const root = mkdtempSync(join(tmpdir(), "tunabot-tarefas-"));
  roots.push(root);
  const folder = join(root, "tasks", "sessao");
  mkdirSync(folder, { recursive: true });
  for (const [id, subject] of [
    [1, "Corrigir"],
    [2, "Testar"],
  ] as const)
    writeFileSync(join(folder, `${id}.json`), JSON.stringify({ id: String(id), subject, status: "pending" }));
  const plan = newClaudePlanState();
  plan.steps.set("3", { step: "Entregar", status: "pending" });
  restoreClaudePlan(plan, root, "sessao", { taskId: "1", status: "completed" });
  expect([...plan.steps.values()].map((task) => task.step)).toEqual(["Corrigir", "Testar", "Entregar"]);
});

it("discards a saved list made of tasks from an earlier delivery, but keeps the current one", () => {
  const stage = "claude_implement" as const;
  const runs = [{ stage, status: "completed" as const, completedAt: "2027-01-01T10:00:00.000Z" }];
  const finished = (text: string, createdAt: string) => ({
    stage,
    title: `Claude concluiu a tarefa 1 de 4: ${text}`,
    metadata: { taskCompleted: true },
    createdAt,
  });
  const before = "2027-01-01T09:00:00.000Z";
  const now = "2027-01-01T11:00:00.000Z";
  const events = [
    finished("Relevo", before),
    finished("Marcas", before),
    finished("Gerar o instalador", before),
    finished("Corrigir", now),
  ];
  const done = (...texts: string[]) => texts.map((text): JobLiveTask => ({ text, status: "completed" }));
  expect(isLeftoverList(done("Corrigir", "Relevo", "Marcas", "Gerar o instalador"), stage, runs, events)).toBe(true);
  expect(isLeftoverList(done("Corrigir", "Gerar o instalador"), stage, runs, events)).toBe(false);
  expect(isLeftoverList(done("Relevo", "Marcas", "Gerar o instalador"), stage, [], events)).toBe(false);
});
