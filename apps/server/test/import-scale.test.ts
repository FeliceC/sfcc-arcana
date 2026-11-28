import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { makeApp } from "./helpers";
import { ImportService } from "../src/import/import.service";
import { parseUpload } from "../src/import/parse";

// Only on demand: ARCANA_SCALE=sites,prefs[,hugeMb] npx vitest run test/import-scale
const [SITES = 0, PREFS = 0, HUGE_MB = 0] = (process.env.ARCANA_SCALE ?? "").split(",").map(Number);

function bigExport(sites: number, prefs: number, hugeMb: number, edition = "") {
  const defs = Array.from({ length: prefs }, (_, i) => `<attribute-definition attribute-id="pref${i}"><display-name xml:lang="x-default">Preference ${i}</display-name><type>${i === 0 ? "text" : "string"}</type></attribute-definition>`).join("");
  const meta = `<?xml version="1.0" encoding="UTF-8"?><metadata xmlns="http://www.demandware.com/xml/impex/metadata/2006-10-31"><type-extension type-id="SitePreferences"><custom-attribute-definitions>${defs}</custom-attribute-definitions><group-definitions><attribute-group group-id="Scale">${Array.from({ length: prefs }, (_, i) => `<attribute attribute-id="pref${i}"/>`).join("")}</attribute-group></group-definitions></type-extension></metadata>`;
  const huge = JSON.stringify({ rows: "x".repeat(Math.max(0, hugeMb) * 1024 * 1024) });
  const files: Record<string, Uint8Array> = { "x/meta/system-objecttype-extensions.xml": strToU8(meta) };
  for (let s = 0; s < sites; s++) {
    const block = (instance: string) => `<${instance}>${Array.from({ length: prefs }, (_, i) => `<preference preference-id="pref${i}">${i === 0 && s === 0 && instance === "production" ? huge : `${instance}-${s}-${i}${edition}`}</preference>`).join("")}</${instance}>`;
    files[`x/sites/SITE${s}/preferences.xml`] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><preferences xmlns="http://www.demandware.com/xml/impex/preferences/2007-03-31"><custom-preferences>${block("development")}${block("staging")}${block("production")}</custom-preferences></preferences>`);
  }
  return zipSync(files, { level: 6 });
}

async function timed<T>(label: string, run: () => Promise<T> | T) {
  const start = performance.now();
  const result = await run();
  console.log(`${label.padEnd(28)} ${Math.round(performance.now() - start).toString().padStart(7)} ms   heap ${Math.round(process.memoryUsage().heapUsed / 1048576)} MB`);
  return result;
}

describe.runIf(SITES > 0)("import at scale", () => {
  it(`${SITES} sites × ${PREFS} preferences × 3 instances${HUGE_MB ? ` + one ${HUGE_MB} MB value` : ""}`, async () => {
    const zip = await timed("build zip", () => bigExport(SITES, PREFS, HUGE_MB || 0));
    console.log(`zip size                     ${(zip.length / 1048576).toFixed(1)} MB`);
    await timed("parse only", () => parseUpload(zip));
    const app = await makeApp();
    const admin = (await app.auth.setup("root@example.com", "Root", "root password long")).id;
    const svc = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);
    const dry = await timed("dry run (empty db)", () => svc.run(admin, zip, { dryRun: true }));
    console.log(`preview payload              ${(JSON.stringify(dry).length / 1048576).toFixed(1)} MB`);
    await timed("baseline import", () => svc.run(admin, zip, { dryRun: false, baseline: true }));
    await timed("dry run (all unchanged)", () => svc.run(admin, zip, { dryRun: true }));
    const edited = bigExport(SITES, PREFS, HUGE_MB || 0, "-v2");
    const real = await timed("import edits to changeset", () => svc.run(admin, edited, { dryRun: false }));
    expect(real.changesetId).toBeTruthy();
    console.log(`changes                      ${real.changes.length}`);
    await app.close();
  }, 1_800_000);
});
