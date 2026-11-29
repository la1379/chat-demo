/**
 * 真品验证的构建配置（不进构建产物）。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { createConfig } from '../rspack.config.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export default defineConfig(() => {
  const base = createConfig()
  return {
    ...base,
    mode: 'development',
    devtool: false,
    entry: './verify/build-deck-entry.ts',
    output: {
      ...base.output,
      path: path.resolve(root, 'verify/dist-build'),
      clean: true,
    },
    plugins: base.plugins?.filter((plugin) => plugin?.constructor?.name !== 'HtmlRspackPlugin'),
  }
})
