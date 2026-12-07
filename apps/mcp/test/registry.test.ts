import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as Record<string, unknown>;

// server.json is what the MCP Registry publishes about noergo.com. The registry refuses a
// version it already holds, so the file moves with the release.
it('server.json describes this release within the registry\u2019s limits', () => {
  const doc = json('../../../server.json') as { name: string; description: string; version: string; remotes: unknown };
  expect(doc.version).toBe(json('../../../package.json').version);
  expect(doc.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  expect(doc.description.length).toBeLessThanOrEqual(100);
  expect(doc.remotes).toEqual([{ type: 'streamable-http', url: 'https://noergo.com/mcp' }]);
});
