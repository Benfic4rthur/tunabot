import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PermissionCard } from "./PermissionCard";

afterEach(cleanup);

it("shows what the agent wants to do and sends the answer", () => {
  const onAnswer = vi.fn();
  const permission = {
    id: "pedido",
    agent: "GPT (Codex)",
    title: "GPT (Codex) pede permissão para apagar arquivos ou pastas",
    detail: "Remove-Item testes",
    askedAt: "2026-12-24T15:00:00.000Z",
  };
  render(<PermissionCard permission={permission} busy={false} onAnswer={onAnswer} />);
  expect(screen.getByRole("region", { name: "Pedido de permissão" })).toHaveTextContent("Remove-Item testes");
  fireEvent.click(screen.getByRole("button", { name: "Permitir" }));
  fireEvent.click(screen.getByRole("button", { name: "Permitir sempre" }));
  fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
  expect(onAnswer.mock.calls).toEqual([
    ["pedido", true],
    ["pedido", true, true],
    ["pedido", false],
  ]);
});

it("shows the reason when automatic approval was not used", () => {
  render(
    <PermissionCard
      permission={{
        id: "pedido-2",
        agent: "GPT (Codex)",
        title: "GPT (Codex) pede permissão para rodar um comando",
        detail: "npm test",
        reason: "A resposta automática não foi usada porque o isolamento não está ativo.",
        askedAt: "2026-12-24T15:00:00.000Z",
      }}
      busy={false}
      onAnswer={vi.fn()}
    />,
  );
  expect(screen.getByRole("region", { name: "Pedido de permissão" })).toHaveTextContent(
    "A resposta automática não foi usada porque o isolamento não está ativo.",
  );
});
