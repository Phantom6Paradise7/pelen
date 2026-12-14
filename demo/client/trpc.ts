import {
  createPelenClient,
  trpcAiSettingsClient,
  trpcChatTransport,
  trpcSystemTelemetryClient,
  trpcUsageClient,
} from "@pelen/kit/rpc";
import type { DemoPelenRouter } from "../server/app.js";

export const pelenClient = createPelenClient<DemoPelenRouter>({
  url: "/api/trpc",
});

export const chatTransport = trpcChatTransport(pelenClient);
export const aiSettingsClient = trpcAiSettingsClient(pelenClient);
export const systemClient = trpcSystemTelemetryClient(pelenClient);
export const usageClient = trpcUsageClient(pelenClient);
