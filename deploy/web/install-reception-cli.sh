#!/bin/sh
# The reception adapter and existing OA workflows share the pinned Node runtime.
set -eu
source_dir=/app/packages/huaqing-cli-dist
package=huaqing-cli-0.1.0-dev.73.tgz
target=/app/.build/huaqing-cli-reception
base=/app/.build/huaqing-cli
(cd "$source_dir" && sha256sum -c "$package.sha256")
mkdir -p "$target"
tar -xzf "$source_dir/$package" --strip-components=1 -C "$target"
node - "$base" "$target" <<'JS'
const assert = require('node:assert/strict')
const [base, target] = process.argv.slice(2)
assert.equal(require(target + '/package.json').version, '0.1.0-dev.73')
const load = path => require(path + '/npm-shrinkwrap.json').packages
const existing = load(base), release = load(target)
for (const [name, dependency] of Object.entries(release)) {
  if (name && !dependency.dev) {
    assert.equal(existing[name]?.version, dependency.version, name)
    assert.equal(existing[name]?.integrity, dependency.integrity, name)
  }
}
JS
ln -s "$base/node_modules" "$target/node_modules"
node /app/scripts/huaqing-cli/e10-compat.mjs "$target"
node /app/scripts/huaqing-cli/reception-readback-compat.mjs "$target"
chmod a+rx "$target/dist/cli.js"
install -m 0755 /app/deploy/web/huaqing-reception /usr/local/bin/huaqing-reception
huaqing-reception schema oa.expense.reception.draft --format json --non-interactive > /dev/null
