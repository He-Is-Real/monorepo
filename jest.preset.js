const nxPreset = require('@nx/jest/preset').default;

// Without Nx's ts-jest transform: apps/web, the only project on Jest, compiles its tests with Next's.
const { transform: _tsJest, ...preset } = nxPreset;

module.exports = preset;
