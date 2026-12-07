/**
 * What crawlers may read on this instance: the public pages (home, how to connect agents,
 * sign-in, shared links). The app sits behind sign-in and the API and OAuth routes are not
 * pages. Sign-in and shared links stay crawlable on purpose: they answer `noindex`, which a
 * crawler only obeys if it is allowed to fetch the page.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const body = ['User-agent: *', 'Allow: /', 'Disallow: /api/', 'Disallow: /oauth/', 'Disallow: /mcp', 'Disallow: /*/app', 'Disallow: /*/admin', ''].join('\n');
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}
