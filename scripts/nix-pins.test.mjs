// The Nix package (nix/package.nix) repeats the ONNX Runtime pin scripts/prepare-meikiocr.mjs
// stages for Linux: Nix needs it as a literal, and only the weekly Nix workflow would notice a
// stale copy. This keeps the two in step in every CI run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath, URL } from 'node:url'
import path from 'node:path'
import { runtimeIdentity } from './meikiocr-runtime.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => readFile(path.join(root, file), 'utf8')

test('nix/package.nix pins the ONNX Runtime package prepare-meikiocr.mjs stages on Linux', async () => {
  const [nix, script] = await Promise.all([read('nix/package.nix'), read('scripts/prepare-meikiocr.mjs')])
  const nixVersion = /ortVersion = "([^"]+)";/.exec(nix)?.[1]
  const nixSha = /ortPackage = pkgs\.fetchurl \{[\s\S]*?sha256 = "([0-9a-f]{64})";/.exec(nix)?.[1]
  assert.ok(nixVersion, 'nix/package.nix: no ortVersion')
  assert.ok(nixSha, 'nix/package.nix: no sha256 in ortPackage')
  for (const target of ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu']) {
    const { version } = runtimeIdentity({ argv: ['--target', target], env: {} })
    assert.equal(nixVersion, version, `nix/package.nix stages ONNX Runtime ${nixVersion}, ${target} uses ${version}`)
  }
  const archive = `Microsoft.ML.OnnxRuntime.${nixVersion}.nupkg`
  const scriptSha = new RegExp(`'${archive.replaceAll('.', '\\.')}': '([0-9a-f]{64})'`).exec(script)?.[1]
  assert.ok(scriptSha, `scripts/prepare-meikiocr.mjs has no checksum for ${archive}`)
  assert.equal(nixSha, scriptSha, `${archive}: nix/package.nix and scripts/prepare-meikiocr.mjs disagree`)
})
