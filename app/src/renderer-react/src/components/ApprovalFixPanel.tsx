import { Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface ApprovalFixPanelProps {
  issues: readonly string[];
  busy: boolean;
  onCancel: () => void;
  onFix: (issues: string[]) => void;
  onAsk: (text: string) => void;
}

const panelClass = "mt-3 rounded-xl border border-teal-400/40 bg-[#111214] p-3.5";
const cancelClass =
  "rounded-xl border border-white/[0.12] bg-[#1d1f24] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-[#262930]";
const sendClass =
  "inline-flex items-center gap-1.5 rounded-xl bg-teal-300 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-teal-200 disabled:bg-white/10 disabled:text-zinc-400";

/** Lets the user pick what goes back for fixes, or describe a change when the review left nothing. */
export function ApprovalFixPanel({ issues, busy, onCancel, onFix, onAsk }: ApprovalFixPanelProps) {
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [text, setText] = useState("");
  const first = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const chosen = issues.filter((issue) => !skipped.has(issue));
  useEffect(() => {
    (first.current ?? field.current)?.focus({ preventScroll: true });
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  useEffect(() => {
    if (first.current) first.current.indeterminate = chosen.length > 0 && chosen.length < issues.length;
  }, [chosen.length, issues.length]);

  if (issues.length === 0) {
    return (
      <section ref={panel} aria-label="Pedir mudança" className={panelClass}>
        <label className="block text-sm font-medium text-zinc-100">
          O que você quer mudar?
          <textarea
            ref={field}
            rows={4}
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="mt-2 w-full rounded-xl border border-white/[0.12] bg-[#17181c] px-3.5 py-2.5 text-sm font-normal leading-relaxed text-zinc-100 focus:border-teal-400 focus:outline-none"
          />
        </label>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onCancel} className={cancelClass}>
            Cancelar
          </button>
          <button
            type="button"
            disabled={busy || text.trim().length === 0}
            onClick={() => onAsk(text.trim())}
            className={sendClass}
          >
            <Send className="h-3.5 w-3.5" />
            Enviar pedido
          </button>
        </div>
      </section>
    );
  }

  const toggle = (issue: string) =>
    setSkipped((current) => {
      const next = new Set(current);
      if (!next.delete(issue)) next.add(issue);
      return next;
    });
  const rowClass = "flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 hover:bg-white/[0.05]";
  return (
    <section ref={panel} aria-label="Escolher o que corrigir" className={panelClass}>
      <h3 className="px-2 text-sm font-medium text-zinc-100">O que você quer corrigir?</h3>
      <div className="mt-2 text-[13px] leading-relaxed text-zinc-100">
        <label className={`${rowClass} border-b border-white/[0.1] font-medium`}>
          <input
            ref={first}
            type="checkbox"
            checked={chosen.length === issues.length}
            onChange={() => setSkipped(new Set(chosen.length === issues.length ? issues : []))}
            className="mt-0.5 h-4 w-4 shrink-0 accent-teal-300"
          />
          Todos
        </label>
        {issues.map((issue) => (
          <label key={issue} className={rowClass}>
            <input
              type="checkbox"
              checked={!skipped.has(issue)}
              onChange={() => toggle(issue)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-teal-300"
            />
            <span className="min-w-0 break-words">{issue}</span>
          </label>
        ))}
      </div>
      {chosen.length < issues.length && (
        <p className="mt-2 px-2 text-xs text-zinc-300">O que você desmarcar fica guardado nas notas da revisão.</p>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className={cancelClass}>
          Cancelar
        </button>
        <button
          type="button"
          disabled={busy || chosen.length === 0}
          onClick={() => onFix(chosen)}
          className={sendClass}
        >
          <Send className="h-3.5 w-3.5" />
          {chosen.length === 0 ? "Marque pelo menos um" : `Enviar ${chosen.length} para corrigir`}
        </button>
      </div>
    </section>
  );
}
