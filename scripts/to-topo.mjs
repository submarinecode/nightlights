import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { topology } from "topojson-server"

const geoDir = process.argv[2] || "/tmp/nighteye-geo"
const outDir = process.argv[3] || "public/topo"

mkdirSync(join(outDir, "admin1"), { recursive: true })

const countries = JSON.parse(readFileSync(join(geoDir, "countries.geojson"), "utf8"))
const world = topology({ countries }, 1e5)
writeFileSync(join(outDir, "countries.topojson"), JSON.stringify(world))
console.log("countries.topojson", Buffer.byteLength(JSON.stringify(world)))

const files = readdirSync(join(geoDir, "admin1")).filter((f) => f.endsWith(".json"))
let bytes = 0
for (const file of files) {
  const raw = JSON.parse(readFileSync(join(geoDir, "admin1", file), "utf8"))
  const objects = {
    country: {
      type: "FeatureCollection",
      features: [raw.country],
    },
    regions: raw.regions?.features?.length
      ? raw.regions
      : { type: "FeatureCollection", features: [] },
  }
  let topo
  try {
    topo = topology(objects, 1e5)
  } catch (err) {
    console.error("topo failed", file, err.message)
    continue
  }
  const text = JSON.stringify(topo)
  bytes += text.length
  writeFileSync(join(outDir, "admin1", file), text)
}
console.log("admin1 files", files.length, "bytes", bytes)
