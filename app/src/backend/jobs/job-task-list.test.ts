import type { JobLiveTask } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { applyTaskMarks, readChecklist } from "./job-checklist";
import { extendDiary, savedDiary } from "./job-progress-store";
import { continueTaskList, keepOneTaskActive, type ResumedTaskList } from "./job-task-list";

const done = (text: string): JobLiveTask => ({ text, status: "completed" });
const now = (text: string): JobLiveTask => ({ text, status: "inProgress" });
const next = (text: string): JobLiveTask => ({ text, status: "pending" });
const resumed = (): ResumedTaskList => ({
  tasks: [done("Criar a química"), done("Criar a geologia"), now("Mostrar em 3D"), next("Testar")],
  regrouped: null,
});

describe("keepOneTaskActive", () => {
  it("shows only the first active task as active and leaves the others to do", () => {
    const list = [done("Medir"), now("Registrar"), now("Conferir"), next("Publicar"), now("Otimizar")];
    expect(keepOneTaskActive(list)).toEqual([
      done("Medir"),
      now("Registrar"),
      next("Conferir"),
      next("Publicar"),
      next("Otimizar"),
    ]);
    expect(keepOneTaskActive([done("Medir"), next("Publicar")])).toEqual([done("Medir"), next("Publicar")]);
  });
});

describe("continueTaskList", () => {
  it("keeps showing the saved list until the agent sends one", () => {
    expect(continueTaskList(resumed(), null)).toEqual(resumed().tasks);
  });

  it("uses the agent's list when nothing was dropped and never reopens a finished task", () => {
    const live = [
      now("Criar a química."),
      done("Criar a geologia"),
      done("Mostrar em 3D"),
      now("Testar"),
      next("Medir"),
    ];
    expect(continueTaskList(resumed(), live).map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "inProgress",
      "pending",
    ]);
  });

  it("keeps every saved task in place when the user asked for no change", () => {
    const live = [done("Mostrar em 3D"), now("Testar"), next("Medir")];
    expect(continueTaskList(resumed(), live)).toEqual([
      done("Criar a química"),
      done("Criar a geologia"),
      done("Mostrar em 3D"),
      now("Testar"),
      next("Medir"),
    ]);
    expect(continueTaskList(resumed(), [now("Testar")]).map((task) => task.text)).toEqual(
      resumed().tasks.map((task) => task.text),
    );
  });

  it("lets a task leave the list after the user asked for a change", () => {
    const list = { ...resumed(), changedByUser: true };
    expect(continueTaskList(list, [now("Testar"), next("Medir")])).toEqual([
      done("Criar a química"),
      done("Criar a geologia"),
      now("Testar"),
      next("Medir"),
    ]);
  });

  it("keeps the finished tasks when the agent regroups the list, and still counts new ones", () => {
    const list = { ...resumed(), changedByUser: true };
    const first = [done("Criar química e geologia"), now("Escrever os textos"), next("Testar")];
    expect(continueTaskList(list, first)).toEqual([
      done("Criar a química"),
      done("Criar a geologia"),
      now("Escrever os textos"),
      next("Testar"),
    ]);
    const second = [done("Criar química e geologia"), done("Escrever os textos"), now("Testar")];
    expect(continueTaskList(list, second)).toEqual([
      done("Criar a química"),
      done("Criar a geologia"),
      done("Escrever os textos"),
      now("Testar"),
    ]);
  });
});

describe("readChecklist", () => {
  const written =
    "Aqui está a lista atualizada:\n\n1. **[Pronto]** Corrigir os testes de `a.ts`\n2. **[Em andamento]** Comparar os campos\n3. **[Falta]** Gerar o instalador";

  it("reads a list whose status is written in words", () => {
    expect(readChecklist(written)).toEqual({
      note: "",
      tasks: [done("Corrigir os testes de `a.ts`"), now("Comparar os campos"), next("Gerar o instalador")],
      marks: [],
    });
  });

  it("updates the fixed list by number, without the agent sending it again", () => {
    const { note, tasks, marks } = readChecklist(
      "Terminei a comparação.\nTarefa 2: pronta\n**Tarefa 3: em andamento**",
    );
    expect({ note, tasks }).toEqual({ note: "Terminei a comparação.", tasks: [] });
    expect(applyTaskMarks(readChecklist(written).tasks, marks)).toEqual([
      done("Corrigir os testes de `a.ts`"),
      done("Comparar os campos"),
      now("Gerar o instalador"),
    ]);
  });

  it("leaves ordinary text alone", () => {
    const text = "A tarefa 3: pronta para testar amanhã.";
    expect(readChecklist(text)).toEqual({ note: text, tasks: [], marks: [] });
  });

  it("removes a leading item number only when it matches the item position", () => {
    const repeated = [
      "- [x] 1. Incluir a cobrança automática",
      "- [~] 2) Ajustar a lista no painel",
      "3. [ ] 3. Rodar os testes",
      "- [ ] 1. Voltar para o passo anterior",
      "- [ ] 2027. Atualizar o calendário",
    ].join("\n");
    expect(readChecklist(repeated).tasks).toEqual([
      done("Incluir a cobrança automática"),
      now("Ajustar a lista no painel"),
      next("Rodar os testes"),
      next("1. Voltar para o passo anterior"),
      next("2027. Atualizar o calendário"),
    ]);

    const otherLeading = ["- [x] 2. Conferir a segunda etapa", "- [ ] 1.5s de atraso máximo"].join("\n");
    expect(readChecklist(otherLeading).tasks).toEqual([
      done("2. Conferir a segunda etapa"),
      next("1.5s de atraso máximo"),
    ]);
  });
});

describe("stage diary", () => {
  it("keeps every update, replaces a half-written one and never repeats", () => {
    const first = extendDiary([], ["Li o projeto.", "Teste em"]);
    const second = extendDiary(first, ["Li o projeto.", "Teste em andamento.", "Testes passaram."]);
    expect(second).toEqual(["Li o projeto.", "Teste em andamento.", "Testes passaram."]);
  });

  it("belongs only to its stage and round", () => {
    const saved = { stage: "claude_implement", round: 2, diary: ["Motor pronto."] };
    expect(savedDiary(saved, "claude_implement", 2)).toEqual(["Motor pronto."]);
    expect(savedDiary(saved, "claude_implement", 3)).toEqual([]);
    expect(savedDiary(null, "claude_implement", 2)).toEqual([]);
  });
});
