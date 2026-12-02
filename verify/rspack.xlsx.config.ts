/**
 * 报表生成探针的构建配置（不进构建产物）。
 * 入口 verify/xlsx-entry.ts，输出 verify/dist-xlsx。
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
    entry: './verify/xlsx-entry.ts',
    output: {
      ...base.output,
      path: path.resolve(root, 'verify/dist-xlsx'),
      clean: true,
    },
    plugins: base.plugins?.filter((plugin) => plugin?.constructor?.name !== 'HtmlRspackPlugin'),
  }
})
