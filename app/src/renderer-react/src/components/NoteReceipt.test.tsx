import type { JobTimelineEvent } from "@openbot/contracts/ipc-jobs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NoteReceipt } from "./NoteReceipt";

function event(id: string, change: Partial<JobTimelineEvent>): JobTimelineEvent {
  return {
    id,
    jobId: "job",
    kind: "agent_message",
    actor: "codex",
    stage: "claude_implement",
    title: "",
    body: "",
    metadata: {},
    createdAt: "2026-12-23T22:30:00.000Z",
    ...change,
  };
}

const note = event("1", { kind: "user_message", actor: "user", body: "Teste o mínimo", metadata: { note: true } });
const receipt = event("2", { title: "GPT (Codex) registrou sua observação", body: "Anotado. Eles recebem depois." });

describe("receipt of a note sent while the job is paused", () => {
  afterEach(cleanup);

  it("says the note is saved and, after the job continues, that it was delivered", () => {
    const view = render(<NoteReceipt timeline={[note, receipt]} index={0} />);
    expect(screen.getByRole("status")).toHaveTextContent("Anotado. Eles recebem depois.");
    view.rerender(<NoteReceipt timeline={[note, receipt, event("3", { kind: "stage_started" })]} index={0} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Recado entregue ao agente às/u);
  });

  it("replaces the warning when the next stage gets the message, but not in another request", () => {
    const missed = event("2", {
      kind: "agent_action",
      title: "Claude ainda não recebeu sua mensagem",
      metadata: { receiptFor: "1", delivered: false },
    });
    const started = event("4", { kind: "stage_started" });
    const view = render(<NoteReceipt timeline={[note, missed]} index={0} />);
    expect(screen.getByRole("status")).toHaveTextContent("Claude ainda não recebeu sua mensagem");
    view.rerender(<NoteReceipt timeline={[note, missed, started]} index={0} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Recado entregue ao agente às/u);
    const newRequest = event("3", { kind: "user_message", metadata: { followUp: true } });
    view.rerender(<NoteReceipt timeline={[note, missed, newRequest, started]} index={0} />);
    expect(screen.getByRole("status")).toHaveTextContent("ainda não recebeu");
    const analysis = event("4", { kind: "stage_started", metadata: { flowKind: "audit" } });
    view.rerender(<NoteReceipt timeline={[note, missed, analysis]} index={0} />);
    expect(screen.getByRole("status")).toHaveTextContent("ainda não recebeu");
  });

  it("stays quiet for a message that was answered", () => {
    render(<NoteReceipt timeline={[note, event("2", { title: "Resposta", body: "Sim." })]} index={0} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
