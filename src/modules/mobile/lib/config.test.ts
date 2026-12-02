import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOBILE_CONFIG,
  parseConfig,
  relayErrors,
  startOptions,
} from "@/modules/mobile/lib/config";

const relay = {
  ...DEFAULT_MOBILE_CONFIG,
  mode: "relay" as const,
  relayHost: "oracle",
  publicUrl: "https://term.example.com/",
  telegramOwnerId: "12345",
};

describe("mobile config", () => {
  it("builds relay start options", () => {
    expect(relayErrors(relay)).toBeNull();
    expect(startOptions(relay)).toEqual({
      relay: {
        host: "oracle",
        remotePort: 8770,
        publicUrl: "https://term.example.com",
      },
      telegramOwnerId: 12345,
    });
    expect(startOptions(DEFAULT_MOBILE_CONFIG)).toBeNull();
  });

  it("rejects option injection and bad URLs", () => {
    expect(
      relayErrors({ ...relay, relayHost: "-oProxyCommand=x" }),
    ).not.toBeNull();
    expect(relayErrors({ ...relay, relayHost: "a b" })).not.toBeNull();
    expect(relayErrors({ ...relay, publicUrl: "http://x.com" })).not.toBeNull();
    expect(
      relayErrors({ ...relay, publicUrl: "https://x.com/#a" }),
    ).not.toBeNull();
    expect(relayErrors({ ...relay, relayPort: 80 })).not.toBeNull();
    expect(relayErrors({ ...relay, telegramOwnerId: "me" })).not.toBeNull();
  });

  it("parses stored config defensively", () => {
    expect(parseConfig("not json")).toEqual(DEFAULT_MOBILE_CONFIG);
    expect(parseConfig(null)).toEqual(DEFAULT_MOBILE_CONFIG);
    expect(parseConfig('{"mode":"relay","relayPort":"9"}')).toMatchObject({
      mode: "relay",
      relayPort: 8770,
    });
  });
});
