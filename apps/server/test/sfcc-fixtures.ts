import { strToU8, zipSync } from "fflate";

/** A site export with two preference groups, used by the drift and publish tests. Acme_API_Key is meant to be a secret. */
export const META = `<?xml version="1.0" encoding="UTF-8"?>
<metadata xmlns="http://www.demandware.com/xml/impex/metadata/2006-10-31">
  <type-extension type-id="SitePreferences">
    <custom-attribute-definitions>
      <attribute-definition attribute-id="shopMode"><type>string</type></attribute-definition>
      <attribute-definition attribute-id="maxItems"><display-name xml:lang="de">Korb</display-name><display-name xml:lang="x-default">Basket size</display-name><description xml:lang="x-default">Most items a basket may hold</description><type>int</type></attribute-definition>
      <attribute-definition attribute-id="enableChat"><type>boolean</type></attribute-definition>
      <attribute-definition attribute-id="Acme_API_Key"><type>string</type></attribute-definition>
      <attribute-definition attribute-id="label"><type>string</type></attribute-definition>
    </custom-attribute-definitions>
    <group-definitions>
      <attribute-group group-id="Shop"><attribute attribute-id="shopMode"/><attribute attribute-id="maxItems"/><attribute attribute-id="enableChat"/><attribute attribute-id="Acme_API_Key"/></attribute-group>
      <attribute-group group-id="Other"><attribute attribute-id="label"/></attribute-group>
    </group-definitions>
  </type-extension>
</metadata>`;
export const PREFS = `<?xml version="1.0" encoding="UTF-8"?>
<preferences xmlns="http://www.demandware.com/xml/impex/preferences/2007-03-31"><custom-preferences><staging>
  <preference preference-id="shopMode">open</preference><preference preference-id="maxItems">50</preference>
  <preference preference-id="enableChat">true</preference><preference preference-id="Acme_API_Key">k-123</preference>
  <preference preference-id="label">x</preference>
</staging></custom-preferences></preferences>`;

export const exportZip = () => zipSync({ "x/meta/m.xml": strToU8(META), "x/sites/Acme/preferences.xml": strToU8(PREFS) });
