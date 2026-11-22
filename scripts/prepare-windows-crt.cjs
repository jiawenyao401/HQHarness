const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { promisify } = require('node:util')
const execFile = promisify(require('node:child_process').execFile)

// The OA keyring and other MSVC addons import these DLLs. An installed build
// must not depend on a redistributable that only exists on the build machine.
async function prepareWindowsCrt(context) {
  if (context.electronPlatformName !== 'win32') return
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('Windows CRT packaging requires a native Windows x64 builder')
  }
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const available = [...new Set([...await fs.readdir(system), ...await fs.readdir(context.appOutDir)])]
  const names = available.filter(name => /^(?:vcruntime140|msvcp140|concrt140|vcomp140).*\.dll$/iu.test(name))
  for (const required of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    if (!names.some(name => name.toLowerCase() === required)) names.push(required)
  }
  const sources = await Promise.all(names.map(async name => {
    const installed = path.join(system, name)
    try { await fs.access(installed); return installed }
    catch { return path.join(context.appOutDir, name) }
  }))
  const quote = value => `'${value.replaceAll("'", "''")}'`
  const script = `$ErrorActionPreference='Stop'; @(${sources.map(quote).join(',')}) | ForEach-Object {
    $signature=Get-AuthenticodeSignature -LiteralPath $_
    [pscustomobject]@{ name=[IO.Path]::GetFileName($_); status=[string]$signature.Status;
      signer=[string]$signature.SignerCertificate.Subject;
      sha256=(Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLower();
      version=[string](Get-Item -LiteralPath $_).VersionInfo.FileVersion }
  } | ConvertTo-Json -Compress`
  const { stdout } = await execFile(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')
  ], { windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024 })
  const records = JSON.parse(stdout.replace(/^\uFEFF/u, '').trim())
  if (!Array.isArray(records) || records.length !== names.length) throw new Error('Windows CRT verification returned invalid metadata')
  // Validate every input before writing any of the application-local runtime.
  const verified = []
  for (const [index, name] of names.entries()) {
    const metadata = records.find(record => record.name === name)
    if (metadata?.status !== 'Valid' || !/(?:^|,\s*)O=Microsoft Corporation(?:,|$)/u.test(metadata.signer)) {
      throw new Error(`Windows CRT must have a valid Microsoft signature: ${name}`)
    }
    const bytes = await fs.readFile(sources[index])
    const pe = bytes.length >= 64 ? bytes.readUInt32LE(60) : -1
    if (bytes.toString('ascii', 0, 2) !== 'MZ' || pe < 0 || pe + 6 > bytes.length ||
        bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0' || bytes.readUInt16LE(pe + 4) !== 0x8664 ||
        createHash('sha256').update(bytes).digest('hex') !== metadata.sha256) {
      throw new Error(`Windows CRT is not the verified x64 DLL: ${name}`)
    }
    verified.push({ bytes, metadata })
  }
  const targets = new Set([context.appOutDir])
  // Node loads addons with an altered DLL search path. Their dependencies must
  // also sit beside the addon, including the separately bundled OA CLI.
  async function collect(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) await collect(file)
      else if (entry.isFile() && /\.(?:node|exe)$/iu.test(entry.name)) targets.add(directory)
    }
  }
  await collect(path.join(context.appOutDir, 'resources'))
  for (const target of targets) {
    for (const { bytes, metadata } of verified) await fs.writeFile(path.join(target, metadata.name), bytes)
  }
  await fs.writeFile(path.join(context.appOutDir, 'windows-crt.json'), `${JSON.stringify({
    source: 'Microsoft Visual C++ Redistributable', architecture: 'x64', files: verified.map(({ metadata }) => metadata)
  }, null, 2)}\n`)
  console.log('Packaged verified Microsoft Visual C++ runtime for Windows x64')
}

module.exports = { prepareWindowsCrt }
