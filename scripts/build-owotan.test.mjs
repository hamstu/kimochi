/**
 * Kimochi's OwOtan package (scripts/build-owotan.mjs) is OwOtan's Chrome build with the
 * single-thread hoshidicts build packed instead of the threaded one, which needs a cross-origin
 * isolated page no webview gives the app origin.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { assetNames, hostedUrl, kimochiExcludes, patchVariants } from './build-owotan.mjs'

const variants = () => ({
  defaultVariant: 'base',
  variants: [
    { name: 'base', excludeFiles: ['dev'] },
    { name: 'chrome', inherit: 'base', excludeFiles: ['lib/hoshidicts.js', 'lib/hoshidicts.wasm', 'safari.js'] },
    { name: 'firefox', inherit: 'base', excludeFiles: ['lib/hoshidicts-threads.wasm'] }
  ]
})

test('the chrome package keeps the single-thread build and leaves out the threaded one', () => {
  assert.deepEqual(kimochiExcludes(['lib/hoshidicts.js', 'lib/hoshidicts.wasm', 'safari.js']), [
    'safari.js',
    'lib/hoshidicts-threads.js',
    'lib/hoshidicts-threads.wasm'
  ])
  const patched = patchVariants(variants())
  assert.deepEqual(patched.variants[1].excludeFiles, [
    'safari.js',
    'lib/hoshidicts-threads.js',
    'lib/hoshidicts-threads.wasm'
  ])
  // Nothing else changes.
  assert.deepEqual(patched.variants[0], variants().variants[0])
  assert.deepEqual(patched.variants[2], variants().variants[2])
})

test('a manifest-variants.json that changed shape stops the build', () => {
  assert.throws(() => patchVariants({ variants: [] }), /no chrome variant/)
  const packsSingle = variants()
  packsSingle.variants[1].excludeFiles = ['safari.js']
  assert.throws(() => patchVariants(packsSingle), /no longer leaves out/)
})

test('the pin names the hosted build of its own tag and commit', async () => {
  const source = JSON.parse(await readFile(new URL('../extensions/owotan.source.json', import.meta.url), 'utf8'))
  const { build } = source
  assert.equal(build.tag, source.version)
  assert.match(build.commit, /^[0-9a-f]{40}$/)
  const names = assetNames(build)
  assert.equal(names.zip, `owotan-${build.tag}-${build.commit.slice(0, 12)}-chrome.zip`)
  assert.equal(source.asset.url, hostedUrl(build, names.zip))
  assert.equal(source.sourceArchive, hostedUrl(build, names.source))
  assert.match(source.license, /^GPL-3\.0/)
})
