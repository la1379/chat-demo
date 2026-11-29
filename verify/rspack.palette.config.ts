/**
 * 版式等价性验证的构建配置（不进构建产物）。
 * 入口 verify/palette-entry.ts，输出 verify/dist-palette。
 * index.html 由 verify/run_layout_parity.py 写（与其它 verify 脚本同一约定）。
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
    entry: './verify/palette-entry.ts',
    output: {
      ...base.output,
      path: path.resolve(root, 'verify/dist-palette'),
      clean: true,
    },
    plugins: base.plugins?.filter((plugin) => plugin?.constructor?.name !== 'HtmlRspackPlugin'),
  }
})
