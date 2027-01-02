import type { JobLiveTask } from "@openbot/contracts/ipc";

export interface TaskMark {
  number: number;
  status: JobLiveTask["status"];
}

const WRITTEN_STATUS =
  /(?:\*\*|__)?\[\s*(?:(pront[oa]|feit[oa]|conclu[ií]d[oa]|ok|✓|✔|✅)|(em andamento|fazendo(?: agora)?|agora)|(falta|pendente|a fazer|aguardando|não iniciad[oa]))\s*\](?:\*\*|__)?/giu;
const CHECKLIST_BREAK = /(?<![-*+•]|\d[.)])\s+(?:(?:[-*+•]|\d{1,2}[.)])\s+)?(?=\[(?:\s|x|X|~|-)\]\s)/gu;
const CHECKLIST_LINE = /^\s*(?:(?:[-*+•]|\d{1,2}[.)])\s+)?\[(\s|x|X|~|-)\]\s+(.+)$/u;
const LEADING_POSITION = /^(\d+)[.)]\s+(.+)$/u;
const MARK_LINE = /^\s*(?:[-*+•]\s+)?(?:\*\*)?tarefa\s+(\d{1,2})\s*:\s*(pronta|em andamento)\.?(?:\*\*)?\.?\s*$/iu;

function stripOwnNumber(text: string, position: number): string {
  const match = LEADING_POSITION.exec(text);
  return match && match[1] === String(position) && match[2] ? match[2] : text;
}

export function readChecklist(raw: string): { note: string; tasks: JobLiveTask[]; marks: TaskMark[] } {
  const marks: TaskMark[] = [];
  const unmarked = raw
    .split("\n")
    .filter((line) => {
      const [, number, status] = MARK_LINE.exec(line) ?? [];
      if (!number || !status) return true;
      marks.push({ number: Number(number), status: /pronta/iu.test(status) ? "completed" : "inProgress" });
      return false;
    })
    .join("\n");
  const text = unmarked
    .replace(WRITTEN_STATUS, (_all, done?: string, active?: string) => (done ? "[x]" : active ? "[~]" : "[ ]"))
    .replace(CHECKLIST_BREAK, "\n");
  const notes: string[] = [];
  const tasks: JobLiveTask[] = [];
  for (const line of text.split("\n")) {
    const [, mark = "", task = ""] = CHECKLIST_LINE.exec(line) ?? [];
    if (!task && /^\s*[-*+•]\s*$/u.test(line)) continue;
    if (!task) {
      notes.push(line);
      continue;
    }
    if (tasks.length === 0) {
      while (notes.at(-1)?.trim() === "") notes.pop();
      if (notes.at(-1)?.trimEnd().endsWith(":")) notes.pop();
    }
    const status = /x/iu.test(mark) ? "completed" : mark.trim() ? "inProgress" : "pending";
    const text = stripOwnNumber(task.replace(/\s+/gu, " ").trim(), tasks.length + 1);
    tasks.push({ text, status });
  }
  return tasks.length < 2 ? { note: unmarked, tasks: [], marks } : { note: notes.join("\n"), tasks, marks };
}

export function applyTaskMarks(tasks: readonly JobLiveTask[], marks: readonly TaskMark[]): JobLiveTask[] {
  const next = [...tasks];
  for (const { number, status } of marks) {
    const task = next[number - 1];
    if (!task || (task.status === "completed" && status === "inProgress")) continue;
    if (status === "inProgress")
      next.forEach((entry, index) => {
        if (entry.status === "inProgress") next[index] = { ...entry, status: "pending" };
      });
    next[number - 1] = { ...task, status };
  }
  return next;
}
