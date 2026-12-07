/**
 * The install links and commands of the Agents page, built from this instance's address so
 * a self-hosted noergo hands out its own server, never noergo.com. Each form is the one the
 * vendor documents (see docs/mcp-clients.md).
 */

/** The name an assistant shows for the server. */
export const SERVER_NAME = 'noergo';

/** Vendor pages that take no parameters: the person pastes the address there. */
export const CHATGPT_PLUGINS = 'https://chatgpt.com/plugins';
export const GROK_CONNECTORS = 'https://grok.com/connectors';
export const GEMINI_WEB = 'https://gemini.google.com';

/** The MCP endpoint of the instance at `publicUrl`. */
export function mcpServerUrl(publicUrl: string): string {
  return `${publicUrl.replace(/\/+$/, '')}/mcp`;
}

/**
 * claude.ai's add-connector dialog with the name and address filled in. The person reviews
 * them and confirms; a signed-out person signs in first. `organization` is the Owner's
 * version for Team and Enterprise plans.
 */
export function claudeConnectorLink(server: string, { organization = false }: { organization?: boolean } = {}): string {
  const page = organization ? 'admin-settings/connectors' : 'customize/connectors';
  return `https://claude.ai/${page}?modal=add-custom-connector&connectorName=${encodeURIComponent(SERVER_NAME)}&connectorUrl=${encodeURIComponent(server)}`;
}

/**
 * Grok Build (formerly Cursor) keeps the `cursor://` scheme and its handler id. `config` is
 * the server's entry in mcp.json, base64 of its JSON, then URL-encoded.
 */
export function grokBuildLink(server: string): string {
  const config = Buffer.from(JSON.stringify({ url: server }), 'utf8').toString('base64');
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(SERVER_NAME)}&config=${encodeURIComponent(config)}`;
}

/** VS Code opens the server's details for review before installing it. The query is the whole JSON, URL-encoded. */
export function vscodeLink(server: string): string {
  return `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER_NAME, type: 'http', url: server }))}`;
}

/**
 * The same link for a web page: vscode.dev hands it to the editor and says so when the
 * editor is not installed, where a bare `vscode:` link would do nothing.
 */
export function vscodeWebLink(server: string): string {
  return `https://vscode.dev/redirect?url=${encodeURIComponent(vscodeLink(server))}`;
}

export function claudeCodeCommand(server: string): string {
  return `claude mcp add --transport http ${SERVER_NAME} ${server}`;
}

export function antigravityCommand(server: string): string {
  return `agy mcp add --type http ${SERVER_NAME} ${server}`;
}

/** The entry for an mcp.json (Grok Build, and many other clients). */
export function mcpJson(server: string): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: { url: server } } }, null, 2);
}
