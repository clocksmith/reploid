import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: './deploy/cloudflare/wrangler.api.jsonc' },
    miniflare: {
      r2Buckets: ['ADAPTER_ARTIFACTS'],
      bindings: { ADAPTER_ARTIFACT_BUCKET: 'test-adapters', ADAPTER_DOWNLOAD_ORIGIN: 'https://reploid-api.test',
        ADAPTER_DOWNLOAD_SECRET: 'c3ludGhldGljLXRlc3Qtc2VjcmV0LXRoYXRzLWxvbmc', MIGRATION_TOKEN: 'migration-test-token', PEER_ROOMS_DRAIN_UNTIL: '2999-01-01T00:00:00.000Z', REPLOID_RELEASE_SOURCE_REVISION: 'a'.repeat(40) },
      // Stands in for reploid-swarm's /rtc-config: echoes what the coordinator forwarded.
      serviceBindings: {
        SWARM(request) {
          return Response.json({ forwarded: { url: request.url, origin: request.headers.get('Origin'), authorization: request.headers.get('Authorization') } },
            { status: request.headers.get('Authorization') ? 200 : 401 });
        }
      }
    }
  })],
  test: { include: ['tests/cloudflare/api.spec.js'], testTimeout: 15000 }
});
