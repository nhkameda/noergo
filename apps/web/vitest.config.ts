import { fileURLToPath } from 'node:url';
import { defineProject } from 'vitest/config';

export default defineProject({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    name: 'web',
    include: ['test/**/*.test.ts'],
    // next-auth imports next/server without an extension, which Node's own loader refuses;
    // through Vite it resolves, and auth.ts loads (test/session-check.test.ts).
    server: { deps: { inline: ['next-auth'] } },
  },
});
