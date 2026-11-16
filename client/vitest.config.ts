import { defineConfig } from 'vitest/config';

// Unit tests for framework-free domain logic (core/domain, core/data, core/model).
export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts'],
    environment: 'node',
    reporters: ['default'],
  },
});
