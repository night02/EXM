// Gera um icone ICO 256x256 simples, sem dependencias externas.
const fs = require('node:fs')
const path = require('node:path')

const SIZE = 256
const xor = Buffer.alloc(SIZE * SIZE * 4)
const and = Buffer.alloc((SIZE * SIZE) / 8)

function setPixel(x, y, r, g, b, a) {
  const row = SIZE - 1 - y // BMP dentro do ICO e bottom-up
  const offset = (row * SIZE + x) * 4
  xor[offset] = b
  xor[offset + 1] = g
  xor[offset + 2] = r
  xor[offset + 3] = a
}

const c = (SIZE - 1) / 2
const radius = SIZE * 0.46
const chipMin = Math.round(SIZE * 0.31)
const chipMax = Math.round(SIZE * 0.68)
const lineThickness = Math.max(2, Math.round(SIZE * 0.025))

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const dx = x - c
    const dy = y - c
    if (Math.sqrt(dx * dx + dy * dy) > radius) continue

    let r = 109, g = 125, b = 255, a = 255
    const insideChip = x >= chipMin && x <= chipMax && y >= chipMin && y <= chipMax
    if (insideChip) {
      r = 232; g = 244; b = 255
    }
    const onHorizontal = (Math.abs(y - c) <= lineThickness / 2) && (x < chipMin || x > chipMax)
    const onVertical = (Math.abs(x - c) <= lineThickness / 2) && (y < chipMin || y > chipMax)
    if (onHorizontal || onVertical) {
      r = 34; g = 211; b = 238
    }
    setPixel(x, y, r, g, b, a)
  }
}

const header = Buffer.alloc(40)
header.writeUInt32LE(40, 0)
header.writeInt32LE(SIZE, 4)
header.writeInt32LE(SIZE * 2, 8)
header.writeUInt16LE(1, 12)
header.writeUInt16LE(32, 14)
header.writeUInt32LE(0, 16)
header.writeUInt32LE(xor.length + and.length, 20)

const image = Buffer.concat([header, xor, and])
const dir = Buffer.alloc(6 + 16)
dir.writeUInt16LE(0, 0)
dir.writeUInt16LE(1, 2)
dir.writeUInt16LE(1, 4)
dir.writeUInt8(0, 6) // 256 é representado por 0 no diretorio ICO
dir.writeUInt8(0, 7)
dir.writeUInt8(0, 8)
dir.writeUInt8(0, 9)
dir.writeUInt16LE(1, 10)
dir.writeUInt16LE(32, 12)
dir.writeUInt32LE(image.length, 14)
dir.writeUInt32LE(22, 18)

const outDir = path.join(__dirname, '..', 'build')
fs.mkdirSync(outDir, { recursive: true })
const out = path.join(outDir, 'icon.ico')
fs.writeFileSync(out, Buffer.concat([dir, image]))
console.log(`OK: ${out} (${image.length + dir.length} bytes, ${SIZE}x${SIZE})`)
