import type { JobLiveTask } from "@openbot/contracts/ipc";
import type { JobStageId, JobStageRun, JobTimelineEvent } from "@openbot/contracts/ipc-jobs";

const LEFTOVER_TASKS = 3;

export interface ResumedTaskList {
  readonly tasks: readonly JobLiveTask[];
  regrouped: ReadonlySet<string> | null;
  changedByUser?: boolean;
}

export function continueTaskList(resumed: ResumedTaskList, live: readonly JobLiveTask[] | null): JobLiveTask[] {
  if (!live || live.length === 0) return [...resumed.tasks];
  const finished = resumed.tasks.filter((task) => task.status === "completed");
  const finishedKeys = new Set(finished.map(taskKey));
  const liveKeys = new Set(live.map(taskKey));
  if (resumed.tasks.every((task) => liveKeys.has(taskKey(task))))
    return live.map((task) => (finishedKeys.has(taskKey(task)) ? { ...task, status: "completed" } : task));
  const savedKeys = new Set(resumed.tasks.map(taskKey));
  resumed.regrouped ??= new Set(
    finished.length > 0
      ? live
          .filter((task) => task.status === "completed")
          .map(taskKey)
          .filter((key) => !savedKeys.has(key))
      : [],
  );
  const { regrouped } = resumed;
  const sharesOpenTask = resumed.tasks.some((task) => task.status !== "completed" && liveKeys.has(taskKey(task)));
  if (!resumed.changedByUser && sharesOpenTask) {
    const liveByKey = new Map(live.map((task) => [taskKey(task), task]));
    return [
      ...resumed.tasks.map((task) =>
        task.status === "completed" ? task : { ...task, status: liveByKey.get(taskKey(task))?.status ?? task.status },
      ),
      ...live.filter((task) => {
        const key = taskKey(task);
        return !savedKeys.has(key) && !(task.status === "completed" && regrouped.has(key));
      }),
    ];
  }
  return [
    ...finished,
    ...live.filter((task) => {
      const key = taskKey(task);
      return !finishedKeys.has(key) && !(task.status === "completed" && regrouped.has(key));
    }),
  ];
}

export function isLeftoverList(
  tasks: readonly JobLiveTask[],
  stage: JobStageId,
  runs: readonly Pick<JobStageRun, "stage" | "status" | "completedAt">[],
  events: readonly Pick<JobTimelineEvent, "stage" | "title" | "metadata" | "createdAt">[],
): boolean {
  const delivered = runs.findLast((run) => run.stage === stage && run.status === "completed")?.completedAt;
  if (!delivered) return false;
  const olderKeys = new Set(
    events.flatMap((event) => {
      if (event.stage !== stage || event.metadata.taskCompleted !== true || event.createdAt > delivered) return [];
      const text = /tarefa \d+ de \d+: (.+)$/su.exec(event.title)?.[1];
      return text ? [taskKey({ text, status: "completed" })] : [];
    }),
  );
  const older = tasks.filter((task) => task.status === "completed" && olderKeys.has(taskKey(task))).length;
  return older >= LEFTOVER_TASKS && older * 2 > tasks.length;
}

export function keepOneTaskActive(tasks: JobLiveTask[]): JobLiveTask[] {
  const active = tasks.findIndex((task) => task.status === "inProgress");
  if (active < 0) return tasks;
  return tasks.map((task, index) =>
    task.status === "inProgress" && index !== active ? { ...task, status: "pending" } : task,
  );
}

export function taskKey(task: JobLiveTask): string {
  return task.text
    .toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
