import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewNotesCard } from "./ReviewNotesCard";

afterEach(cleanup);

it("junta as notas em um pedido só e deixa remover uma por uma", () => {
  const notes = ["Menu: sombra torta.", "Ajuda: texto cortado."].map((text, index) => ({
    id: `n${index}`,
    text,
    round: 1,
    createdAt: "2026-12-28T00:00:00.000Z",
  }));
  const onFix = vi.fn();
  const onRemove = vi.fn();
  const onUndo = vi.fn();
  const view = render(<ReviewNotesCard notes={notes} busy={false} onFix={onFix} onRemove={onRemove} onUndo={onUndo} />);
  fireEvent.click(screen.getByText("2 notas da revisão guardadas"));
  fireEvent.click(screen.getByText("Corrigir todas"));
  expect(onFix).toHaveBeenCalledWith(expect.stringContaining("- Menu: sombra torta.\n- Ajuda: texto cortado."));
  fireEvent.click(screen.getByLabelText("Remover a nota: Ajuda: texto cortado."));
  expect(onRemove).toHaveBeenCalledWith("n1");
  expect(screen.queryByText("Desfazer")).toBeNull();
  view.rerender(<ReviewNotesCard notes={[]} busy={false} onRemove={onRemove} onUndo={onUndo} />);
  fireEvent.click(screen.getByText("Desfazer"));
  expect(onUndo).toHaveBeenCalledWith("n1");
  view.rerender(<ReviewNotesCard notes={notes} busy={false} onRemove={onRemove} onUndo={onUndo} />);
  expect(screen.queryByText("Desfazer")).toBeNull();
  expect(screen.queryByText("Corrigir todas")).toBeNull();
});
