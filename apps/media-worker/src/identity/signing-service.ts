/**
 * The signing service's settings and address, from its Cloud Run description
 * (`gcloud run services describe cert-signer --format=json`, which `worker-identity.sh enrol`
 * pipes to the CLI): its settings are what OpenTofu deployed, and the worker's certificate
 * requests go to its address, so only an https one is taken.
 */
export function signingService(description: string): {
  settings: Map<string, string>;
  url: string;
} {
  const service = JSON.parse(description) as {
    spec?: {
      template?: {
        spec?: { containers?: { env?: { name: string; value?: string }[] }[] };
      };
    };
    status?: { url?: string };
  };
  const settings = new Map(
    (service.spec?.template?.spec?.containers?.[0]?.env ?? []).map((e) => [
      e.name,
      e.value ?? '',
    ]),
  );
  const url = service.status?.url ?? '';
  if (!/^https:\/\/[a-z0-9.-]+$/.test(url))
    throw new Error('the signing service has no https address yet');
  return { settings, url };
}
