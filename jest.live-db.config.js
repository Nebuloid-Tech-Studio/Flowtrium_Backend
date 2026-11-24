// Jest settings for the PostgreSQL live-screen suite in CI only. ts-jest normally type-checks every imported file with a
// full TypeScript program, which ran out of memory on this model-heavy graph. Type safety is not given up: the
// "Typecheck" and "Build" steps compile the whole project, test files included, with `tsc`.
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { isolatedModules: true, diagnostics: false }],
  },
};
