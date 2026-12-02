#!/usr/bin/env bash
# 把构建产物发布到 GitHub Pages（gh-pages 分支）。
#
# 为什么走分支而不是 Actions：
#   Actions 路线要求 gh token 带 workflow scope，而本机 gh 连 github.com 不稳定；
#   git push（SSH）一直是通的。分支发布不需要任何 GitHub API 权限，
#   也不需要 GitHub 帮我们构建 —— 构建在本地做，产物可先验后用。
#
# 为什么用 orphan 分支 + 临时仓库：
#   不碰 family-ai 的历史，产物分支里只放 dist 内容，干净可丢弃。
#   用 --force 覆盖是刻意的：gh-pages 是派生产物，不是需要保历史的源码。

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

# 口令来源，按优先级两条：
#   1. 环境变量 ACCESS_PASSWORD（临时覆盖用）
#   2. 本地 .env 里的 ACCESS_PASSWORD=（常规用法，已 gitignore）
#
# 为什么默认走 .env：
#   口令写在命令行里会进 shell 历史，也会出现在任何记录命令的地方。
#   放进本地 .env 只落在磁盘一个被忽略的文件里，换口令就是改一行文本。
if [ -z "${ACCESS_PASSWORD:-}" ] && [ -f .env ]; then
  # 只取 ACCESS_PASSWORD 这一行，支持 `KEY=value` 与 `KEY="value"` 两种写法。
  # 不能用 `source .env` —— 那会执行文件里的任意代码。
  ACCESS_PASSWORD="$(sed -n 's/^[[:space:]]*ACCESS_PASSWORD[[:space:]]*=[[:space:]]*//p' .env | tail -n 1)"
  ACCESS_PASSWORD="${ACCESS_PASSWORD%\"}"; ACCESS_PASSWORD="${ACCESS_PASSWORD#\"}"
  ACCESS_PASSWORD="${ACCESS_PASSWORD%\'}"; ACCESS_PASSWORD="${ACCESS_PASSWORD#\'}"
  ACCESS_PASSWORD="$(printf '%s' "$ACCESS_PASSWORD" | sed 's/[[:space:]]*$//')"
  export ACCESS_PASSWORD
fi

if [ -z "${ACCESS_PASSWORD:-}" ]; then
  echo "缺少访问口令。两种给法（任选其一）：" >&2
  echo "  A. 在项目根目录建 .env，写一行：  ACCESS_PASSWORD=你的口令" >&2
  echo "  B. 临时覆盖：                    ACCESS_PASSWORD=你的口令 bash deploy_pages.sh" >&2
  exit 1
fi

echo "== 1/4 构建 =="
NODE_ENV=production ./node_modules/.bin/rspack build

if [ ! -f dist/index.html ]; then
  echo "构建产物缺失：dist/index.html 不存在" >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "== 2/4 准备产物分支 =="
cp -r dist/. "$TMP"/
# Jekyll 会忽略下划线开头的文件；关掉它，防止将来加了 _assets 之类被吞
touch "$TMP/.nojekyll"
# 让 Pages 不把这份产物当项目源码展示
printf 'Deployed from the family-ai branch by deploy_pages.sh\n' > "$TMP/README.txt"

cd "$TMP"
git init -q -b gh-pages
git add -A
git -c user.name="$(git -C "$ROOT" config user.name || echo deploy)" \
    -c user.email="$(git -C "$ROOT" config user.email || echo deploy@local)" \
    commit -q -m "deploy: $(date '+%Y-%m-%d %H:%M') $(git -C "$ROOT" rev-parse --short HEAD)"

echo "== 3/4 推送 gh-pages =="
# 用与原仓库相同的 remote，保证走同一套 SSH 配置
REMOTE="$(git -C "$ROOT" remote get-url origin)"
git remote add origin "$REMOTE"
git push --force origin gh-pages

echo "== 4/4 完成 =="
COUNT="$(find . -type f -not -path './.git/*' | wc -l | tr -d ' ')"
echo "产物 $COUNT 个文件已推送到 gh-pages"
echo "若这是首次部署，去仓库 Settings → Pages，Source 选 'Deploy from a branch'，分支选 gh-pages / (root)"
