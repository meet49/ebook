import { connection } from "next/server";
import { getSiteConfig } from "@/lib/server-api";

/**
 * Tells ad buyers that Google may sell ads on this site, using the AdSense publisher ID saved in
 * the admin settings. The last field is Google's own fixed ID, the same for every AdSense site.
 */
export async function GET() {
  await connection();
  const config = await getSiteConfig();
  const headers = { "Content-Type": "text/plain; charset=utf-8" };
  // The API can't be reached: ask Google to come back later rather than say there is no file.
  if (!config) return new Response("Temporarily unavailable\n", { status: 503, headers: { ...headers, "Retry-After": "300" } });

  const publisherId = config.ads?.adsensePublisherId;
  if (!publisherId) return new Response("Not found\n", { status: 404, headers });
  return new Response(`google.com, ${publisherId.replace(/^ca-/, "")}, DIRECT, f08c47fec0942fa0\n`, { headers });
}
