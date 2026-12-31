import type { JobTimelineEvent } from "@openbot/contracts/ipc-jobs";
import { Check, CheckCheck, type LucideIcon } from "lucide-react";
import { formatShortTime } from "../lib/stage-meta";

// A stage gets the saved messages of its own request when it starts. The phases of an analysis do not.
function nextStageStart(events: readonly JobTimelineEvent[]): JobTimelineEvent | null {
  const next = events.find((event) => event.kind === "stage_started" || event.metadata.followUp === true);
  return next?.kind === "stage_started" && !next.metadata.flowKind ? next : null;
}

function handedOverText(event: JobTimelineEvent): string {
  return `Recado entregue ao agente às ${formatShortTime(event.createdAt)}.`;
}

export function NoteReceipt({ timeline, index }: { timeline: readonly JobTimelineEvent[]; index: number }) {
  const live = timeline.findLast((event) => event.metadata.receiptFor === timeline[index]?.id);
  if (live?.metadata.delivered === false) {
    const handedOver = nextStageStart(timeline.slice(timeline.indexOf(live) + 1));
    if (handedOver) return <Receipt icon={CheckCheck} text={handedOverText(handedOver)} />;
    return (
      <p
        role="status"
        className="mt-1.5 rounded-lg border border-orange-400/30 bg-orange-400/[0.08] px-2.5 py-1.5 text-xs text-orange-200"
      >
        {live.title}. Para entregar agora, clique em Pausar com segurança e depois em Retomar de onde parou.
      </p>
    );
  }
  if (live) return <Receipt icon={CheckCheck} text={`${live.title} em ${formatShortTime(live.createdAt)}.`} />;
  const receipt = timeline[index + 1];
  if (!timeline[index]?.metadata.note || !receipt?.title.endsWith("registrou sua observação")) return null;
  const delivered = nextStageStart(timeline.slice(index + 2));
  return <Receipt icon={delivered ? CheckCheck : Check} text={delivered ? handedOverText(delivered) : receipt.body} />;
}

function Receipt({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <p
      role="status"
      className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-emerald-400/25 bg-emerald-500/[0.08] px-2.5 py-1.5 text-xs text-emerald-200"
    >
      <Icon className="mt-px h-3.5 w-3.5 shrink-0" />
      <span>{text}</span>
    </p>
  );
}
