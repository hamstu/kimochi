import test from 'node:test'
import net from 'node:net'
import assert from 'node:assert/strict'
import { mkdtemp, chmod, writeFile, readFile, readdir, readlink, rm, mkdir } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const installer = fileURLToPath(new URL('./steam-deck/install-gaming-mode.sh', import.meta.url))
// The installer runs on SteamOS and relies on GNU coreutils (`mv -T` for the atomic
// `current` symlink swap), which BSD mv on macOS does not have.
const gnuOnly = {
  skip: process.platform !== 'linux' && 'installer needs GNU coreutils (SteamOS)'
}
/**
 * A path as the MSYS `sh` on the Windows runners should see it (`G:\\a\\b` → `/g/a/b`): GNU tar
 * there reads the drive letter of a native path as a remote host. Unchanged elsewhere.
 */
const shellPath = (p) =>
  process.platform === 'win32' ? p.replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase()).replace(/\\/g, '/') : p

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kimochi-install-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const data = path.join(directory, 'user data')
  const artifact = path.join(directory, 'Kimochi.AppImage')
  await writeFile(artifact, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0x41, 0x49, 2]))
  const run = () =>
    spawnSync('sh', [installer, artifact], {
      encoding: 'utf8',
      env: { ...process.env, XDG_DATA_HOME: data }
    })
  return { data, artifact, run }
}
test(
  'install and update use a stable quoted Steam entry and preserve prior version and app data',
  gnuOnly,
  async (t) => {
    const f = await fixture(t)
    await mkdir(path.join(f.data, 'dev.kimochi.app'), { recursive: true })
    const settings = path.join(f.data, 'dev.kimochi.app/settings.json')
    await writeFile(settings, '{"keep":true}')
    assert.equal(f.run().status, 0)
    const root = path.join(f.data, 'kimochi/gaming-mode')
    const first = await readlink(path.join(root, 'current'))
    const desktop = await readFile(path.join(f.data, 'applications/kimochi-gaming-mode.desktop'), 'utf8')
    assert.ok(desktop.includes(`Exec=/bin/sh "${root}/launch.sh"`))
    assert.equal((await readFile(path.join(root, first, 'Kimochi.AppImage'))).length, 11)
    assert.equal(f.run().status, 0)
    assert.notEqual(await readlink(path.join(root, 'current')), first)
    assert.equal((await readdir(path.join(root, 'releases'))).length, 2)
    assert.equal(await readFile(settings, 'utf8'), '{"keep":true}')
  }
)
test('invalid artifact leaves the existing installation untouched', gnuOnly, async (t) => {
  const f = await fixture(t)
  assert.equal(f.run().status, 0)
  const current = path.join(f.data, 'kimochi/gaming-mode/current')
  const before = await readlink(current)
  await writeFile(f.artifact, 'not an AppImage')
  const result = f.run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Expected a Kimochi AppImage/)
  assert.equal(await readlink(current), before)
})
test('desktop entry escapes percent expansion and shell-sensitive characters', gnuOnly, async (t) => {
  const f = await fixture(t)
  const data = f.data + ' % $ ` "'
  const result = spawnSync('sh', [installer, f.artifact], {
    encoding: 'utf8',
    env: { ...process.env, XDG_DATA_HOME: data }
  })
  assert.equal(result.status, 0)
  const desktop = await readFile(path.join(data, 'applications/kimochi-gaming-mode.desktop'), 'utf8')
  assert.ok(desktop.includes('%% \\$ \\` \\"'))
})
test(
  '--link points a new release at the running executable and keeps an existing copied install',
  gnuOnly,
  async (t) => {
    const f = await fixture(t)
    await chmod(f.artifact, 0o755)
    // An existing tarball install (a copied AppImage), as on a Deck set up before Add to Steam.
    assert.equal(f.run().status, 0)
    const root = path.join(f.data, 'kimochi/gaming-mode')
    const launch = await readFile(path.join(root, 'launch.sh'), 'utf8')
    const copied = await readlink(path.join(root, 'current'))
    const linked = spawnSync('sh', [installer, '--link', f.artifact], {
      encoding: 'utf8',
      env: { ...process.env, XDG_DATA_HOME: f.data }
    })
    assert.equal(linked.status, 0, linked.stderr)
    const current = await readlink(path.join(root, 'current'))
    assert.notEqual(current, copied)
    assert.equal(await readlink(path.join(root, current, 'Kimochi.AppImage')), f.artifact)
    // Existing Steam shortcuts point at launch.sh: same path, same content.
    assert.equal(await readFile(path.join(root, 'launch.sh'), 'utf8'), launch)
    assert.equal((await readdir(path.join(root, 'releases'))).length, 2)
    const desktop = await readFile(path.join(f.data, 'applications/kimochi-gaming-mode.desktop'), 'utf8')
    // Steam names a shortcut added from a desktop file after its Name.
    assert.match(desktop, /^Name=Kimochi$/m)
    const portal = await readFile(path.join(f.data, 'applications/dev.kimochi.app.desktop'), 'utf8')
    assert.match(portal, /^NoDisplay=true$/m)
  }
)
test('--link refuses a relative path', gnuOnly, async (t) => {
  const f = await fixture(t)
  await chmod(f.artifact, 0o755)
  const result = spawnSync('sh', [installer, '--link', path.basename(f.artifact)], {
    cwd: path.dirname(f.artifact),
    encoding: 'utf8',
    env: { ...process.env, XDG_DATA_HOME: f.data }
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /absolute path/)
})
test('release companion contains everything needed for installation including the icon', async (t) => {
  const f = await fixture(t)
  const output = path.join(f.data, 'companion.tar.gz')
  await mkdir(f.data, { recursive: true })
  const packager = fileURLToPath(new URL('./steam-deck/package-gaming-mode.sh', import.meta.url))
  const packed = spawnSync('sh', [shellPath(packager), shellPath(f.artifact), shellPath(output)], {
    encoding: 'utf8'
  })
  assert.equal(packed.status, 0, packed.stderr)
  // Relative to its directory: GNU tar on the Windows runners reads a drive letter in an
  // absolute path (`C:\...`) as a remote host and fails to connect to it.
  const contents = spawnSync('tar', ['-tzf', path.basename(output)], {
    cwd: f.data,
    encoding: 'utf8'
  })
  assert.equal(contents.status, 0, contents.stderr)
  assert.match(contents.stdout, /Kimochi-Gaming-Mode\/install-gaming-mode.sh/)
  assert.match(contents.stdout, /Kimochi-Gaming-Mode\/kimochi.png/)
  assert.match(contents.stdout, /Kimochi-Gaming-Mode\/INSTALL.txt/)
  assert.match(contents.stdout, /Kimochi-Gaming-Mode\/Kimochi.AppImage/)
})

test('Steam launch tracks the real process and preserves its registered app ID', gnuOnly, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kimochi-steam-launch-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const socket = path.join(directory, 'gamescope-0')
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const app = path.join(directory, 'fake-app')
  await writeFile(
    app,
    '#!/bin/sh\nprintf "%s\\n" "$$" "$DISPLAY" "$KIMOCHI_STEAM_MANAGED" "$KIMOCHI_STEAM_APP_ID" "$SteamAppId"\n'
  )
  await chmod(app, 0o755)
  const launcher = fileURLToPath(new URL('./steam-deck/launch-from-steam.sh', import.meta.url))
  const result = spawnSync('sh', [launcher, app], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DISPLAY: ':1',
      SteamAppId: '3826138355',
      KIMOCHI_STEAM_APP_ID: '',
      KIMOCHI_GAMESCOPE_DISPLAY: socket
    }
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), [String(result.pid), ':0', '1', '3826138355', '3826138355'])
})

test('--flatpak installs a launcher that starts the Flatpak with the real X display', gnuOnly, async (t) => {
  const f = await fixture(t)
  const installed = spawnSync('sh', [installer, '--flatpak', 'dev.kimochi.app'], {
    encoding: 'utf8',
    env: { ...process.env, XDG_DATA_HOME: f.data }
  })
  assert.equal(installed.status, 0, installed.stderr)
  const root = path.join(f.data, 'kimochi/gaming-mode')
  const release = path.join(root, await readlink(path.join(root, 'current')))
  assert.match(
    await readFile(path.join(release, 'Kimochi.AppImage'), 'utf8'),
    /^exec flatpak run \$\{GDK_BACKEND:\+--env=GDK_BACKEND=\$GDK_BACKEND\} dev\.kimochi\.app "\$@"$/m
  )
  // Steam runs launch.sh; a stand-in `flatpak` shows what Kimochi's Flatpak would be started with.
  const bin = path.join(f.data, 'bin')
  await mkdir(bin)
  await writeFile(
    path.join(bin, 'flatpak'),
    '#!/bin/sh\nprintf "%s\\n" "$*" "$KIMOCHI_HOST_DISPLAY" "$KIMOCHI_STEAM_MANAGED"\n'
  )
  await chmod(path.join(bin, 'flatpak'), 0o755)
  const socket = path.join(f.data, 'gamescope-0')
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const result = spawnSync('sh', [path.join(root, 'launch.sh'), '--flag'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DISPLAY: ':1', KIMOCHI_GAMESCOPE_DISPLAY: socket }
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), ['run --env=GDK_BACKEND=x11 dev.kimochi.app --flag', ':0', '1'])
})

test('--flatpak refuses what is not an app id', gnuOnly, async (t) => {
  const f = await fixture(t)
  const result = spawnSync('sh', [installer, '--flatpak', 'dev.kimochi.app; rm -rf ~'], {
    encoding: 'utf8',
    env: { ...process.env, XDG_DATA_HOME: f.data }
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Not a Flatpak app id/)
})
