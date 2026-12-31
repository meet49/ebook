import { fetchCover } from "@/lib/covers";

/**
 * Book covers, served from the website's cache so they stay visible while the API is down.
 * next.config.ts sends `/api/v1/products/<slug>/cover?v=<version>` here, so links don't change.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string; version: string }> }) {
  const { slug, version } = await params;
  if (!/^[a-z0-9-]{1,80}$/.test(slug) || !/^[a-f0-9]{24}$/.test(version)) return failed(404);

  let cover: Response;
  try {
    cover = await fetchCover(`/api/v1/products/${slug}/cover?v=${version}`, 10_000);
  } catch {
    return failed(503);
  }
  if (!cover.ok) return failed(cover.status === 404 ? 404 : 503);

  return new Response(await cover.arrayBuffer(), {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "public, max-age=2592000",
      "CDN-Cache-Control": "public, max-age=2592000",
    },
  });
}

/** Never cached, so the cover shows up as soon as it can be loaded again. */
function failed(status: 404 | 503): Response {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}
