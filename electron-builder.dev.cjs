const packageJson = require('./package.json')
const brand = require('./brand.config.json')
const { lstatSync, readFileSync } = require('node:fs')
const { isAbsolute } = require('node:path')

const bailianTestKey = process.env.HQHARNESS_BAILIAN_TEST_KEY_FILE
if (bailianTestKey) {
  if (process.env.CI || !isAbsolute(bailianTestKey)) {
    throw new Error('The Bailian test credential requires a local development build and an absolute JSON path')
  }
  try {
    const stat = lstatSync(bailianTestKey)
    if (!stat.isFile() || stat.size > 4096) throw new Error()
    const data = JSON.parse(readFileSync(bailianTestKey, 'utf8'))
    if (Object.keys(data).length !== 1 || typeof data.apikey !== 'string' || !/^sk-[\x21-\x7e]{8,509}$/u.test(data.apikey.trim())) throw new Error()
  } catch {
    throw new Error('The Bailian test credential must be a regular JSON file with one apikey string')
  }
}

const internalOaSettings = process.env.HQHARNESS_INTERNAL_OA_SETTINGS_FILE
if (internalOaSettings && (!bailianTestKey || !isAbsolute(internalOaSettings) || !lstatSync(internalOaSettings).isFile())) {
  throw new Error('Internal OA settings require the local Bailian internal build and an absolute settings file')
}

const artifactPrefix = bailianTestKey ? 'hqharness-bailian-internal' : 'hqharness-dev'
const installedName = bailianTestKey ? brand.productName : brand.developmentProductName

module.exports = {
  ...packageJson.build,
  appId: brand.developmentAppId,
  productName: installedName,
  executableName: bailianTestKey ? installedName : 'HQHarness Dev',
  directories: {
    ...packageJson.build.directories,
    output: 'dist-dev'
  },
  extraMetadata: {
    name: 'hqharness-dev',
    productName: installedName,
    dshDesktopChannel: 'development',
    ...(bailianTestKey && { dshDesktopBailianTest: true })
  },
  artifactName: `${artifactPrefix}-\${os}-\${arch}.\${ext}`,
  ...(bailianTestKey && {
    extraResources: [...packageJson.build.extraResources, { from: bailianTestKey, to: 'bailian-test-key.json' },
      ...(internalOaSettings ? [{ from: internalOaSettings, to: 'internal-oa-settings.json' }] : [])]
  }),
  nsis: {
    ...packageJson.build.nsis,
    ...(bailianTestKey && {
      shortcutName: installedName,
      installerIcon: packageJson.build.win.icon,
      uninstallerIcon: packageJson.build.win.icon
    }),
    artifactName: `${artifactPrefix}-windows-\${arch}-setup.\${ext}`
  },
  publish: null
}
