import { coreProviderForRole, useAgentAppearances } from "./agent-appearance";

const NEUTRAL_AGENT_COLORS = { solid: "#a1a1aa", text: "#d4d4d8" } as const;

/** The mascot color the user chose for this agent, and a lighter tint of it that stays readable as text. */
export function useAgentColors(role: string | null): { solid: string; text: string } {
  const appearances = useAgentAppearances();
  const coreId = role ? coreProviderForRole(role) : null;
  if (!coreId) return NEUTRAL_AGENT_COLORS;
  const { color } = appearances[coreId];
  return { solid: color, text: `color-mix(in srgb, ${color} 60%, white)` };
}
