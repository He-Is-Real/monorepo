const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');
const { optimize } = require('webpack');

// One file with every dependency inside (externalDependencies: 'none'): the worker image copies
// dist/main.js to /usr/lib/worker-identity/agent.js and runs it with Fedora's Node 24, with no
// node_modules on the machine (infra/worker-os/Containerfile).
module.exports = {
  output: {
    path: join(__dirname, 'dist'),
    clean: true,
  },
  plugins: [
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/main.ts',
      tsConfig: './tsconfig.app.json',
      externalDependencies: 'none',
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: false,
      sourceMap: false,
    }),
    // Dynamic imports inside dependencies stay in the one file.
    new optimize.LimitChunkCountPlugin({ maxChunks: 1 }),
  ],
};
