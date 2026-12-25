import fs from 'node:fs'
import path from 'node:path'

const src = path.resolve('dist-electron/preload/index.js')
const dst = path.resolve('dist-electron/preload/index.cjs')

if (!fs.existsSync(src)) {
  throw new Error(`Expected compiled preload at ${src}`)
}

fs.renameSync(src, dst)
