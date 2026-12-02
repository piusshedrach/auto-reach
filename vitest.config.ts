import { defineConfig } from 'vitest/config';

/**
 * The simulated workflow tests touch SQLite, the filesystem, and the real
 * service graph. That is a few hundred milliseconds of real work per test, and
 * this machine also runs other projects, so the default 5s ceiling is too
 * tight. A genuine hang still fails; it just takes longer to say so.
 */
export default defineConfig({
  test: {
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
