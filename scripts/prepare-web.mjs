import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const rootDir = path.resolve(import.meta.dirname, '..')
const webSourcePath = path.join(rootDir, 'web-source.json')
const webDistDir = path.join(rootDir, 'web-dist')
const buildDir = path.join(rootDir, 'build')
const cloneDir = path.join(rootDir, '.web-clone')

function resolveWebRepoDir() {
  if (process.env.FLECTOS_WEB_DIR) {
    const dir = path.resolve(process.env.FLECTOS_WEB_DIR)
    if (!fs.existsSync(path.join(dir, 'package.json'))) {
      throw new Error(`FLECTOS_WEB_DIR does not contain package.json: ${dir}`)
    }
    return dir
  }

  const sibling = path.resolve(rootDir, '..', '..', 'Sito web', 'flectos-web-0.1.0.e')
  if (fs.existsSync(path.join(sibling, 'package.json'))) {
    return sibling
  }

  const source = JSON.parse(fs.readFileSync(webSourcePath, 'utf8'))
  if (!fs.existsSync(path.join(cloneDir, '.git'))) {
    fs.rmSync(cloneDir, { recursive: true, force: true })
    fs.mkdirSync(cloneDir, { recursive: true })
    execFileSync('git', ['init'], { cwd: cloneDir, stdio: 'inherit' })
    execFileSync('git', ['remote', 'add', 'origin', source.repository], { cwd: cloneDir, stdio: 'inherit' })
  }
  execFileSync('git', ['fetch', '--depth', '1', 'origin', source.ref], {
    cwd: cloneDir,
    stdio: 'inherit',
  })
  execFileSync('git', ['checkout', 'FETCH_HEAD'], {
    cwd: cloneDir,
    stdio: 'inherit',
  })
  return cloneDir
}

function runNpm(args, cwd) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(npmCmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      CF_PAGES: '0',
    },
  })
}

function copyRequired(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required asset: ${src}`)
  }
  fs.copyFileSync(src, dst)
}

function main() {
  const webDir = resolveWebRepoDir()
  console.log(`[prepare:web] Using flectos-web from: ${webDir}`)

  if (!fs.existsSync(path.join(webDir, 'node_modules'))) {
    runNpm(['ci'], webDir)
  }

  runNpm(['run', 'build'], webDir)

  const srcDist = path.join(webDir, 'dist')
  if (!fs.existsSync(path.join(srcDist, 'index.html'))) {
    throw new Error(`flectos-web build did not produce ${path.join(srcDist, 'index.html')}`)
  }

  fs.rmSync(webDistDir, { recursive: true, force: true })
  fs.cpSync(srcDist, webDistDir, { recursive: true })

  fs.mkdirSync(buildDir, { recursive: true })
  const iconsDir = path.join(webDir, 'public', 'icons')
  const masterIcon = path.join(buildDir, 'icon-1024.png')
  if (fs.existsSync(masterIcon)) {
    fs.copyFileSync(masterIcon, path.join(buildDir, 'icon.png'))
  } else {
    copyRequired(path.join(iconsDir, 'icon-512.png'), path.join(buildDir, 'icon.png'))
  }
  copyRequired(path.join(iconsDir, 'icon-192.png'), path.join(buildDir, 'tray-source.png'))
  copyRequired(path.join(iconsDir, 'badge-96.png'), path.join(buildDir, 'tray-badge.png'))

  // Clean up legacy generated tray PNGs if present
  for (const oldName of ['tray-icon.png', 'tray-icon-unread.png', 'tray-Template.png']) {
    const oldPath = path.join(buildDir, oldName)
    if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath)
  }

  console.log('[prepare:web] Ready: web-dist/ and real Flectos icons copied to build/.')
}

main()
