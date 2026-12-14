import { PageHeader, UsageCostPanel } from "@pelen/kit/ui";
import { usageClient } from "../trpc.js";

export function UsagePage() {
  return (
    <div class="space-y-5">
      <PageHeader
        title="Usage & Cost"
        description="Inspect attributed LLM requests, token usage, estimated spend, and budget utilization over tRPC v11."
      />
      <UsageCostPanel client={usageClient} />
    </div>
  );
}
