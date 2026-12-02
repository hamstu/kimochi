/* eslint @typescript-eslint/explicit-function-return-type: "off" -- Plain Node script, no TypeScript build. */
// Builds the OwOtan release Kimochi pins (extensions/owotan.source.json), from OwOtan's own tagged
// source, and its corresponding source archive. OwOtan (https://github.com/AuroraWright/owotan) is a
// fork of Yomitan that stores dictionaries with hoshidicts, compiled to WebAssembly. Its releases
// are the Safari app only, so Kimochi builds the Chrome package itself and hosts it, with the source,
// on https://downloads.kimochiapp.com/extensions/owotan/<tag>/.
//
//   node scripts/build-owotan.mjs [--work <dir>] [--out <dir>] [--pin] [--upload]
//
// Needs git, cmake, ninja, Node and the Emscripten SDK named in the pin's `build.emscripten`,
// activated (`source <emsdk>/emsdk_env.sh`), as OwOtan's own `npm run build:hoshidicts` does.
// `--pin` writes the zip's URL, sha256 and size into extensions/owotan.source.json; `--upload` puts
// the zip and the source archive in the bucket with Cloudflare's `cf` CLI (signed in, as for
// `npm run dev-build`). Then `node scripts/sync-extension.mjs owotan --replace` records the file
// hashes from the hosted zip.
//
// What differs from OwOtan's own `npm run build -- --target chrome`: one line of packaging, no code.
// OwOtan's Chrome package carries only the hoshidicts build with threads, which needs a
// cross-origin isolated page, and Kimochi serves it at the app origin, which no webview isolates
// (OwOtan picks the build at run time: dictionary/hoshidicts.js `isCrossOriginIsolated`). So the
// `chrome` variant in dev/data/manifest-variants.json packs the single-thread build
// (`lib/hoshidicts.{js,wasm}`, as its Firefox and Safari packages do) instead of the threaded one.
// Every other file is OwOtan's build output for Chrome, unchanged.
//
// The zip's files are reproducible from the pinned commit and Emscripten; the zip itself is not
// byte for byte (OwOtan's packer stamps the time), which is why the app checks every file against
// extensions/owotan.sha256.json as well as the zip's hash.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ACCOUNT_ID, BUCKET, MIRROR } from './download-mirror.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sourceFile = path.join(root, 'extensions', 'owotan.source.json')

/** The files the Chrome package leaves out, with the single-thread hoshidicts build kept. */
export function kimochiExcludes(excludeFiles) {
  const single = ['lib/hoshidicts.js', 'lib/hoshidicts.wasm']
  const threads = ['lib/hoshidicts-threads.js', 'lib/hoshidicts-threads.wasm']
  return [...excludeFiles.filter((file) => !single.includes(file) && !threads.includes(file)), ...threads]
}

/** OwOtan's manifest variants with the `chrome` variant packing the single-thread build. */
export function patchVariants(variants) {
  const chrome = variants.variants.find((variant) => variant.name === 'chrome')
  if (!chrome || !Array.isArray(chrome.excludeFiles)) throw Error('manifest-variants.json has no chrome variant')
  if (!chrome.excludeFiles.includes('lib/hoshidicts.wasm'))
    throw Error('the chrome variant no longer leaves out lib/hoshidicts.wasm: check what OwOtan packs now')
  return {
    ...variants,
    variants: variants.variants.map((variant) =>
      variant === chrome ? { ...chrome, excludeFiles: kimochiExcludes(chrome.excludeFiles) } : variant
    )
  }
}

/** The asset's file names for a build: `owotan-<tag>-<commit12>-chrome.zip` and its source. */
export function assetNames(build) {
  const stem = `owotan-${build.tag}-${build.commit.slice(0, 12)}`
  return { zip: `${stem}-chrome.zip`, source: `${stem}-source.tar.gz` }
}

/** Where the files are hosted: the download mirror's bucket, under the tag. */
export const hostedUrl = (build, file) => `${MIRROR}/extensions/owotan/${build.tag}/${file}`

function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.status !== 0) throw Error(`${command} ${args.join(' ')} failed (${result.status ?? result.signal})`)
}

function output(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.status !== 0) throw Error(`${command} ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function args(argv) {
  const options = {
    work: path.join(os.tmpdir(), 'kimochi-owotan-build'),
    out: path.join(os.tmpdir(), 'kimochi-owotan-out'),
    pin: false,
    upload: false
  }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--work') options.work = path.resolve(argv[++i])
    else if (argv[i] === '--out') options.out = path.resolve(argv[++i])
    else if (argv[i] === '--pin') options.pin = true
    else if (argv[i] === '--upload') options.upload = true
    else throw Error(`Unknown argument ${argv[i]}`)
  }
  return options
}

async function main() {
  const options = args(process.argv.slice(2))
  const source = JSON.parse(await readFile(sourceFile, 'utf8'))
  const { build } = source
  const emcc = output('emcc', ['--version']).split('\n')[0]
  if (!emcc.includes(` ${build.emscripten} `)) throw Error(`Emscripten ${build.emscripten} is needed; found: ${emcc}`)

  // A fresh checkout of exactly the pinned commit, which the tag must still name.
  await rm(options.work, { recursive: true, force: true })
  await mkdir(options.work, { recursive: true })
  const cwd = options.work
  run('git', ['init', '--quiet'], { cwd })
  run('git', ['fetch', '--quiet', '--depth', '1', build.repository, `refs/tags/${build.tag}`], { cwd })
  const tagged = output('git', ['rev-parse', 'FETCH_HEAD^{commit}'], { cwd })
  if (tagged !== build.commit) throw Error(`${build.tag} is ${tagged}, not the pinned ${build.commit}`)
  run('git', ['checkout', '--quiet', build.commit], { cwd })

  run('npm', ['ci', '--ignore-scripts'], { cwd })
  run('npm', ['run', 'build:hoshidicts'], { cwd })
  run('npm', ['run', 'build:mecab'], { cwd })
  run('npm', ['run', 'license-report:html'], { cwd })
  const variantsFile = path.join(cwd, 'dev', 'data', 'manifest-variants.json')
  const variants = patchVariants(JSON.parse(await readFile(variantsFile, 'utf8')))
  await writeFile(variantsFile, JSON.stringify(variants, null, 4) + '\n')
  run('npm', ['run', 'build', '--', '--target', 'chrome', '--version', build.manifestVersion], { cwd })

  const names = assetNames(build)
  await mkdir(options.out, { recursive: true })
  const zip = path.join(options.out, names.zip)
  await copyFile(path.join(cwd, 'builds', 'yomitan-chrome.zip'), zip)
  // The corresponding source (GPL-3.0): OwOtan at the commit with the packaging change above, and
  // the hoshidicts and MeCab sources its build checked out and patched, without build output.
  run('tar', [
    '-czf',
    path.join(options.out, names.source),
    '--exclude=.git',
    '--exclude=node_modules/.cache/hoshidicts/cmake*',
    '--exclude=node_modules/.cache/mecab/cmake*',
    '--exclude=builds',
    '--exclude=ext/lib',
    '-C',
    path.dirname(cwd),
    ...['dev', 'ext', 'package.json', 'package-lock.json', 'LICENSE', 'README.md', 'CHANGES-FROM-YOMITAN.md'].map(
      (entry) => path.join(path.basename(cwd), entry)
    ),
    path.join(path.basename(cwd), 'node_modules', '.cache', 'hoshidicts'),
    path.join(path.basename(cwd), 'node_modules', '.cache', 'mecab')
  ])

  const bytes = await readFile(zip)
  const asset = {
    url: hostedUrl(build, names.zip),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length
  }
  console.log(`\n${names.zip}: ${asset.size} bytes, sha256 ${asset.sha256}`)
  console.log(`${names.source}: ${(await stat(path.join(options.out, names.source))).size} bytes`)
  if (options.pin) {
    await writeFile(
      sourceFile,
      JSON.stringify({ ...source, asset, sourceArchive: hostedUrl(build, names.source) }, null, 2) + '\n'
    )
    console.log('Pinned in extensions/owotan.source.json.')
  }
  if (options.upload) {
    process.env.CLOUDFLARE_ACCOUNT_ID ||= ACCOUNT_ID
    for (const [file, type] of [
      [names.zip, 'application/zip'],
      [names.source, 'application/gzip']
    ]) {
      const key = new URL(hostedUrl(build, file)).pathname.slice(1)
      run('cf', [
        'r2',
        'objects',
        'put',
        key,
        '--bucket-name',
        BUCKET,
        '--file',
        path.join(options.out, file),
        '--content-type',
        type,
        '--quiet'
      ])
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message ?? error)
    process.exit(1)
  })
}
