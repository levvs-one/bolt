import { rspack } from '@rspack/core';
import { globSync } from 'node:fs';
import path from 'node:path';

import config from '../rspack.config.mjs';

const projectRoot = path.resolve(import.meta.dirname, '..');

export default {
    ...config,
    mode: 'development',
    entry: Object.fromEntries(
        globSync('test/*.test.ts', { cwd: projectRoot }).map((file) => [
            path.basename(file, '.ts'),
            `./${file}`,
        ]),
    ),
    output: {
        path: path.resolve(projectRoot, 'dist/test'),
        filename: '[name].cjs',
        clean: true,
    },
    plugins: config.plugins.filter((plugin) => plugin instanceof rspack.DefinePlugin),
    optimization: { minimize: false },
    devtool: 'source-map',
};
