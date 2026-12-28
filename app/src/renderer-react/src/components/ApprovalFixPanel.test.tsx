import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApprovalFixPanel } from "./ApprovalFixPanel";

afterEach(cleanup);

it("só envia o que está marcado, com Todos marcando e desmarcando tudo", () => {
  const onFix = vi.fn();
  render(<ApprovalFixPanel issues={["Mapa", "Som"]} busy={false} onCancel={vi.fn()} onFix={onFix} onAsk={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Enviar 2 para corrigir" })).toBeEnabled();
  fireEvent.click(screen.getByLabelText("Todos"));
  expect(screen.getByRole("button", { name: "Marque pelo menos um" })).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Som"));
  expect(onFix).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Enviar 1 para corrigir" }));
  expect(onFix).toHaveBeenCalledWith(["Som"]);
});

it("sem problemas, pede para descrever a mudança", () => {
  const onAsk = vi.fn();
  render(<ApprovalFixPanel issues={[]} busy={false} onCancel={vi.fn()} onFix={vi.fn()} onAsk={onAsk} />);
  expect(screen.getByRole("button", { name: "Enviar pedido" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("O que você quer mudar?"), { target: { value: " Fundo azul " } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
  expect(onAsk).toHaveBeenCalledWith("Fundo azul");
});
