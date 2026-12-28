import { PHONE_REPLACED_CODE } from "@openbot/contracts/phone-link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneLink } from "../../../phone/panel/src/link";

class FakeSocket {
  static readonly OPEN = 1;
  static readonly all: FakeSocket[] = [];
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send() {}
  close() {}
}

const lastSocket = () => FakeSocket.all.at(-1);

async function openLink() {
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, true, ["sign"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key)).slice(0, 32);
  const link = new PhoneLink({
    room: "sala",
    id: "celular",
    key: Buffer.from(raw).toString("base64url"),
    computer: "PC",
  });
  link.start();
  await expect.poll(() => FakeSocket.all.length).toBe(1);
  return link;
}

describe("phone reconnection", () => {
  let hidden = false;
  const page = new EventTarget();

  beforeEach(() => {
    hidden = false;
    FakeSocket.all.length = 0;
    Object.defineProperty(page, "hidden", { configurable: true, get: () => hidden });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    vi.stubGlobal("location", { protocol: "https:", host: "painel", origin: "https://painel" });
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("connects again by itself when a late attempt closes the good connection", async () => {
    const link = await openLink();
    lastSocket()?.onclose?.({ code: PHONE_REPLACED_CODE });
    expect(link.snapshot().status).toBe("connecting");
    await expect.poll(() => FakeSocket.all.length, { timeout: 4_000 }).toBe(2);
    link.stop();
  });

  it("tells about another screen only when it keeps happening", async () => {
    const link = await openLink();
    for (let round = 1; round <= 4; round += 1) {
      await expect.poll(() => FakeSocket.all.length, { timeout: 10_000 }).toBe(round);
      expect(link.snapshot().status).toBe("connecting");
      lastSocket()?.onclose?.({ code: PHONE_REPLACED_CODE });
    }
    expect(link.snapshot().status).toBe("replaced");
    link.retry();
    await expect.poll(() => FakeSocket.all.length).toBe(5);
    expect(link.snapshot().status).toBe("connecting");
    link.stop();
  }, 20_000);

  it("reconnects when the panel comes back to the screen", async () => {
    const link = await openLink();
    hidden = true;
    lastSocket()?.onclose?.({ code: PHONE_REPLACED_CODE });
    expect(link.snapshot().status).toBe("connecting");
    hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => FakeSocket.all.length).toBe(2);
    link.stop();
  });
});
