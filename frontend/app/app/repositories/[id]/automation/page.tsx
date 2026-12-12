import { ApiErrorNote } from "@/components/app/error-note";
import { AutomationConsole } from "@/components/repo/automation-console";
import { SectionHeading } from "@/components/ui/card";
import { getRepositoryBundle, getWorkspaces } from "@/lib/app-data";
import { safeGet } from "@/lib/server-api";
import type { SubscriptionResponse, WebhookResponse } from "@/lib/types";

export const metadata = { title: "Automation" };

export default async function AutomationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bundle = await getRepositoryBundle(id);

  if (!bundle.data) {
    return <ApiErrorNote error={bundle.error} retryHref={`/app/repositories/${id}/automation`} />;
  }
  const repository = bundle.data.repository;

  const [subscription, webhook, workspaces] = await Promise.all([
    safeGet<SubscriptionResponse>(`/repositories/${id}/subscription`),
    safeGet<WebhookResponse>(`/repositories/${id}/webhook`),
    getWorkspaces(),
  ]);

  if (!subscription.data) {
    return (
      <ApiErrorNote
        error={subscription.error}
        retryHref={`/app/repositories/${id}/automation`}
        title="Email preferences unavailable"
      />
    );
  }
  if (!webhook.data) {
    return (
      <ApiErrorNote
        error={webhook.error}
        retryHref={`/app/repositories/${id}/automation`}
        title="Webhook unavailable"
      />
    );
  }

  const workspace = workspaces.data?.workspaces.find(
    (item) => item.id === repository.workspace_id,
  );
  const canManage = workspace?.role === "owner" || workspace?.role === "admin";

  return (
    <div className="space-y-3">
      <SectionHeading
        eyebrow="Automation"
        title="Email and push triggers"
        description="Keep the index current without opening the app, and choose which outcomes reach your inbox. Preferences are stored per person; the webhook belongs to the repository."
      />
      <AutomationConsole
        repositoryID={id}
        provider={bundle.data.repository.provider}
        canManage={Boolean(canManage)}
        subscription={subscription.data}
        webhook={webhook.data}
      />
    </div>
  );
}
