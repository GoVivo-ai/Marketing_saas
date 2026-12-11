import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getWorkspaceContext } from "@/lib/data";
import { ENDPOINTS } from "@/lib/dispatch/api-spec";

export const dynamic = "force-dynamic";

export default async function DispatchApiPage() {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const base = process.env.NEXT_PUBLIC_APP_URL ?? "https://platform.govivo.ai";
  const curl = `curl -H "Authorization: Bearer $VIVO_API_KEY" \\\n  "${base}/api/v1/dispatch/runs?workspace=${active.slug}"`;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="space-y-5">
        {ENDPOINTS.map((e) => (
          <Card key={e.path} id={e.path.replace(/\W+/g, "-")}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-300">
                  {e.method}
                </span>
                <code className="text-sm">{e.path}</code>
              </CardTitle>
              <CardDescription>{e.description}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <table className="w-full text-sm">
                <tbody className="divide-y">
                  {e.params.map((p) => (
                    <tr key={p.name}>
                      <td className="w-36 py-1.5 pr-3 align-top">
                        <code className="text-xs">{p.name}</code>
                        <div className="text-[11px] text-muted-foreground">
                          {p.in}
                          {p.in === "path" || p.required ? " · required" : ""}
                        </div>
                      </td>
                      <td className="py-1.5 align-top text-muted-foreground">{p.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <details className="group">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">Example response</summary>
                <pre className="mt-2 max-h-96 overflow-auto rounded-lg bg-muted/60 p-3 text-[11px] leading-relaxed">
                  {JSON.stringify(e.example, null, 2)}
                </pre>
              </details>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="space-y-5">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Getting started</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>
              Create a personal key in{" "}
              <Link href="/settings/general" className="text-foreground underline underline-offset-2">
                Settings → API access
              </Link>{" "}
              and send it as a bearer token. Every call names the workspace; this one is <code className="text-foreground">{active.slug}</code>.
            </p>
            <pre className="overflow-x-auto rounded-lg bg-muted/60 p-3 text-[11px] text-foreground">{curl}</pre>
            <p>
              Read-only, and only for platform admins and the client&apos;s own admins: it returns drivers&apos; contact details. Personal keys only;
              tokens from connected AI apps are refused. 120 requests a minute per key.
            </p>
            <p>
              The full contract as OpenAPI:{" "}
              <a href="/api/v1/dispatch/openapi.json" className="text-foreground underline underline-offset-2">
                openapi.json
              </a>
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Where the data comes from</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>
              The portal connector reads EverDriven with the provider&apos;s own session: runs every 15 minutes, offers every 30, drivers every 3 hours and
              routes every 6, inside the schedule window. Each record says when it was last seen.
            </p>
            <p>Riders&apos; names, contacts, home addresses and stop notes are never read or stored. Through the API a home stop says only that it&apos;s a home and its time, and riders carry only their trip status.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
