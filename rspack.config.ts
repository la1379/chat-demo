import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Configuration } from '@rspack/core'

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string }

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 访问口令的 SHA-256 十六进制值，注入为 __ACCESS_PASSWORD_HASH__；留空则不启用口令门 */
  accessPasswordHash?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = '',
  accessPasswordHash = '',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: './src/main.tsx',
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
    ],
  },
  plugins: [
    // PptxGenJS 里有一段 `import('node:fs')` / `import('node:https')` 的 Node 分支，
    // 运行时由 isNode 守卫，浏览器永远走不到；但打包器只看 URL scheme 就报错。
    // 让它们在编译期被忽略，而不是给浏览器塞 fs 垫片。
    new rspack.IgnorePlugin({ resourceRegExp: /^node:(fs|https)$/ }),
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({
      // 未显式指定时保留官方默认地址
      __API_ORIGIN__: JSON.stringify(apiOrigin || 'https://api.deepseek.com'),
      __ACCESS_PASSWORD_HASH__: JSON.stringify(accessPasswordHash),
    }),
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        // 站点图标：SVG 单文件，不依赖图片工具链
        { from: path.resolve(root, 'public'), to: '.', noErrorOnMissing: true },
      ],
    }),
  ],
  performance: { hints: false },
  devServer: { port: 8090, ...devServer },
})

// eslint-disable-next-line import/no-default-export
export default defineConfig(() => {
  // 口令只以 SHA-256 形式进入产物；明文从不落盘、从不入库
  const password = (process.env.ACCESS_PASSWORD ?? '').trim()
  const accessPasswordHash = password
    ? createHash('sha256').update(password, 'utf8').digest('hex')
    : ''
  if (password) {
    // 构建日志里确认口令确实注入了（只看哈希前缀，不泄露明文）。
    // 这条输出对部署排错很关键：没注入时口令门不会启用，而界面上看不出来。
    // eslint-disable-next-line no-console
    console.log(`访问口令已启用（哈希前 8 位：${accessPasswordHash.slice(0, 8)}…）`)
  }
  return createConfig({
    apiOrigin: process.env.API_ORIGIN ?? '',
    accessPasswordHash,
  })
})
