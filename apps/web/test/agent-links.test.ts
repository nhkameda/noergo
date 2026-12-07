import { describe, expect, it } from 'vitest';
import { antigravityCommand, claudeCodeCommand, claudeConnectorLink, grokBuildLink, mcpJson, mcpServerUrl, vscodeLink, vscodeWebLink } from '@/lib/agent-links';

describe('install links for agents', () => {
  const server = mcpServerUrl('https://notes.example.com');

  it('point at the instance they were built for, with or without a trailing slash or a port', () => {
    expect(server).toBe('https://notes.example.com/mcp');
    expect(mcpServerUrl('https://notes.example.com/')).toBe('https://notes.example.com/mcp');
    expect(mcpServerUrl('http://localhost:3191')).toBe('http://localhost:3191/mcp');
  });

  it('give Claude the name and the percent-encoded address, in the form claude.ai documents', () => {
    expect(claudeConnectorLink(server)).toBe('https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=noergo&connectorUrl=https%3A%2F%2Fnotes.example.com%2Fmcp');
    expect(claudeConnectorLink(server, { organization: true })).toBe(
      'https://claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=noergo&connectorUrl=https%3A%2F%2Fnotes.example.com%2Fmcp',
    );
    const withPort = new URL(claudeConnectorLink(mcpServerUrl('http://localhost:3191')));
    expect(withPort.search).toContain('connectorUrl=http%3A%2F%2Flocalhost%3A3191%2Fmcp');
    expect(withPort.searchParams.get('connectorUrl')).toBe('http://localhost:3191/mcp');
  });

  it('hand Grok Build a config that decodes to the server entry', () => {
    const link = grokBuildLink('http://localhost:3191/mcp');
    expect(link.startsWith('cursor://anysphere.cursor-deeplink/mcp/install?name=noergo&config=')).toBe(true);
    const config = new URL(link).searchParams.get('config')!;
    expect(JSON.parse(Buffer.from(config, 'base64').toString('utf8'))).toEqual({ url: 'http://localhost:3191/mcp' });
    // base64 may end in "=" and carry "+" or "/": they travel encoded.
    expect(link.slice(link.indexOf('config=') + 7)).not.toMatch(/[=+/]/);
  });

  it('hand VS Code the whole JSON, URL-encoded, not base64', () => {
    const link = vscodeLink(server);
    expect(link.startsWith('vscode:mcp/install?%7B')).toBe(true);
    expect(JSON.parse(decodeURIComponent(link.slice('vscode:mcp/install?'.length)))).toEqual({ name: 'noergo', type: 'http', url: 'https://notes.example.com/mcp' });
    // On a web page it travels inside vscode.dev's redirect, whole.
    const web = new URL(vscodeWebLink(server));
    expect(web.origin + web.pathname).toBe('https://vscode.dev/redirect');
    expect(web.searchParams.get('url')).toBe(link);
  });

  it('write the commands and the mcp.json entry with the same address', () => {
    expect(claudeCodeCommand(server)).toBe('claude mcp add --transport http noergo https://notes.example.com/mcp');
    expect(antigravityCommand(server)).toBe('agy mcp add --type http noergo https://notes.example.com/mcp');
    expect(JSON.parse(mcpJson(server))).toEqual({ mcpServers: { noergo: { url: 'https://notes.example.com/mcp' } } });
  });
});
