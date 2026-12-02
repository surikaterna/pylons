import type { InvocationContext, PluginFactory } from "@pylons/contracts";
import { callSchema } from "../watchlist.generated.ts";
import type { WatchlistOwner } from "./owner.ts";
import { capability } from "./plan.ts";

export function watchlistService(
  owner: WatchlistOwner,
  sessionId: string,
  isFeed: (context: InvocationContext) => boolean,
  onCleanup: () => void,
): PluginFactory {
  return {
    async activate({ generation, providers }) {
      const registration = providers.register(capability, {
        async invoke(input, context) {
          const parsed = callSchema.safeParse(input);
          if (!parsed.success) return { success: false, error: { code: "invalid-input" } };
          if (parsed.data.kind === "event" && !isFeed(context)) return { success: false, error: { code: "denied" } };
          if (context.cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
          return { success: true, data: owner.apply(generation, sessionId, parsed.data) };
        },
      });
      if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
      return {
        success: true,
        data: {
          async cleanup() {
            onCleanup();
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
}
