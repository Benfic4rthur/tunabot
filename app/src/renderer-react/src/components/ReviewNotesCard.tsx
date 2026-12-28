import type { JobReviewNote } from "@openbot/contracts/ipc-jobs";
import { NotebookPen, Trash2, Undo2, Wrench } from "lucide-react";
import { useState } from "react";

interface ReviewNotesCardProps {
  notes: readonly JobReviewNote[];
  busy: boolean;
  /** Missing when the job cannot take a request right now. */
  onFix?: (text: string) => void;
  onRemove: (noteId: string) => void;
  onUndo: (noteId: string) => void;
}

export function reviewNotesRequest(notes: readonly JobReviewNote[]): string {
  return `Corrija estas notas guardadas das revisões:\n${notes.map((note) => `- ${note.text}`).join("\n")}`;
}

export function ReviewNotesCard({ notes, busy, onFix, onRemove, onUndo }: ReviewNotesCardProps) {
  const [removedId, setRemovedId] = useState<string | null>(null);
  const undoRow = removedId !== null && !notes.some((note) => note.id === removedId) && (
    <div
      role="status"
      className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.1] bg-[#17181c] py-2 pl-4 pr-2 text-xs text-zinc-200"
    >
      Nota removida.
      <button
        type="button"
        disabled={busy}
        onClick={() => onUndo(removedId)}
        className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold text-sky-300 transition hover:bg-white/[0.08] disabled:opacity-50"
      >
        <Undo2 className="h-3.5 w-3.5" />
        Desfazer
      </button>
    </div>
  );
  if (notes.length === 0) return undoRow || null;
  return (
    <div className="space-y-2">
      <details className="group rounded-2xl border border-white/[0.1] bg-[#17181c] p-4">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 [&::-webkit-details-marker]:hidden">
          <NotebookPen className="h-4 w-4 shrink-0 text-sky-300" />
          <h2 className="min-w-0 flex-1 text-sm font-medium text-zinc-100">
            {notes.length === 1 ? "1 nota da revisão guardada" : `${notes.length} notas da revisão guardadas`}
          </h2>
          <span className="text-xs text-zinc-300 group-open:hidden">Ver</span>
          <span className="hidden text-xs text-zinc-300 group-open:inline">Fechar</span>
        </summary>
        <p className="mt-2 text-xs leading-relaxed text-zinc-300">
          São detalhes leves que não impedem a entrega. Eles ficam aqui até você mandar corrigir ou remover.
        </p>
        <ul className="mt-3 space-y-1.5">
          {notes.map((note) => (
            <li
              key={note.id}
              className="flex items-start gap-2 rounded-xl border border-white/[0.08] bg-[#111214] py-2 pl-3 pr-1.5"
            >
              <span className="min-w-0 flex-1 break-words text-[13px] leading-relaxed text-zinc-100">{note.text}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setRemovedId(note.id);
                  onRemove(note.id);
                }}
                aria-label={`Remover a nota: ${note.text}`}
                title="Remover a nota"
                className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
        {onFix && (
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => onFix(reviewNotesRequest(notes))}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-sky-300 disabled:opacity-50"
            >
              <Wrench className="h-3.5 w-3.5" />
              {notes.length === 1 ? "Corrigir esta nota" : "Corrigir todas"}
            </button>
          </div>
        )}
      </details>
      {undoRow}
    </div>
  );
}
