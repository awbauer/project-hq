import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            ALLOWED_GITHUB_LOGINS: 'octo',
            PMO_API_TOKEN: 'test-token',
            GITHUB_API: 'https://gh.test',
            GITHUB_APP_ID: '1',
            GITHUB_APP_SLUG: 'project-hq-test',
            GITHUB_WEBHOOK_SECRET: 'whsec',
            SESSION_SECRET: 'session-secret',
            DEV_LOGIN: '', // .dev.vars may set it for local dev; tests must exercise real auth
          },
        },
      }),
    ],
    test: { setupFiles: ['./worker/test/setup.ts'], include: ['worker/test/**/*.test.ts'] },
  };
});
