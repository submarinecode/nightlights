import { existsSync, readFileSync } from "node:fs"

const worldPath = "data/world.json"
if (!existsSync(worldPath)) {
  console.error("Missing data/world.json. Run: python3 scripts/build_data.py")
  process.exit(1)
}
const world = JSON.parse(readFileSync(worldPath, "utf8"))
const need = ["USA", "IND", "UKR", "NGA", "CHN"]
const problems = []
if (!Array.isArray(world.years) || world.years.length < 2) problems.push("years")
if (!Array.isArray(world.countries) || world.countries.length < 150) problems.push("country count")
for (const iso of need) {
  const c = world.countries.find((d) => d.iso3 === iso)
  if (!c) problems.push(`missing ${iso}`)
  else if (c.sum.length !== world.years.length || c.sum.some((n) => !Number.isFinite(n))) problems.push(`bad series ${iso}`)
}
for (const year of world.years) {
  const tex = `public/textures/globe/${year}.jpg`
  if (!existsSync(tex)) problems.push(`missing ${tex}`)
}
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
console.log(`NightEye data ok: ${world.countries.length} countries, ${world.years[0]}–${world.years.at(-1)}`)
