import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { environments, secretBlobs, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, encryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { AuditService } from "../audit/audit.service";
import { instanceTypeOf, ORGANIZATION_ID_RE, SfccClient, SfccError, SHORT_CODE_RE } from "../sfcc/client";

/** The instance type comes from the organization ID (prd, stg, dev, sandbox), so the two can't disagree. */
export interface EnvironmentInput {
  name: string;
  shortCode: string;
  organizationId: string;
  clientId?: string | null;
  clientSecret?: string | null; // undefined/empty = keep the stored one
}
const aad = (envId: string) => `env:${envId}:client_secret`;

export type FetchLike = typeof fetch;

@Injectable()
export class EnvironmentsService {
  /** Overridable in tests. */
  fetchImpl?: FetchLike;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly audit: AuditService,
  ) {}

  /** Never returns the secret, only whether one is stored. */
  async list() {
    const rows = await this.db.select().from(environments).orderBy(asc(environments.name));
    return rows.map(({ credentialsSecretId, ...r }) => ({ ...r, hasSecret: !!credentialsSecretId }));
  }

  /** Both fields are checked against fixed patterns, so the server only ever calls *.api.commercecloud.salesforce.com. */
  private validate(input: EnvironmentInput) {
    const shortCode = input.shortCode.trim().toLowerCase();
    const organizationId = input.organizationId.trim().toLowerCase();
    if (!SHORT_CODE_RE.test(shortCode)) throw new BadRequestException("The short code has 8 letters and digits, e.g. kv7kzm78");
    if (!ORGANIZATION_ID_RE.test(organizationId)) throw new BadRequestException("The organization ID looks like f_ecom_zzte_053 or f_ecom_abcd_stg");
    const kind = instanceTypeOf(organizationId);
    // Production is never written directly: replication from staging carries the values.
    return { shortCode, organizationId, kind, writable: kind !== "production" };
  }

  async create(actorId: string, input: EnvironmentInput) {
    const checked = this.validate(input);
    return this.db.transaction(async (tx) => {
      const [env] = await tx.insert(environments).values({ name: input.name, clientId: input.clientId || null, ...checked }).returning();
      if (input.clientSecret) {
        const [blob] = await tx.insert(secretBlobs).values(encryptSecret(input.clientSecret, this.keyring, aad(env!.id))).returning();
        await tx.update(environments).set({ credentialsSecretId: blob!.id }).where(eq(environments.id, env!.id));
      }
      await this.audit.record({ actorId, action: "environment.created", target: env!.id, details: { name: input.name, ...checked } }, tx as unknown as Database);
      return { id: env!.id };
    });
  }

  async update(actorId: string, id: string, input: EnvironmentInput) {
    const checked = this.validate(input);
    const [cur] = await this.db.select().from(environments).where(eq(environments.id, id));
    if (!cur) throw new NotFoundException();
    await this.db.transaction(async (tx) => {
      let credentialsSecretId = cur.credentialsSecretId;
      if (input.clientSecret) {
        const [blob] = await tx.insert(secretBlobs).values(encryptSecret(input.clientSecret, this.keyring, aad(id))).returning();
        credentialsSecretId = blob!.id;
      }
      await tx.update(environments).set({
        name: input.name, clientId: input.clientId || null, ...checked,
        credentialsSecretId, lastTestAt: null, lastTestOk: null, lastTestMessage: null,
      }).where(eq(environments.id, id));
    });
    await this.audit.record({ actorId, action: "environment.updated", target: id, details: { name: input.name, ...checked, secretChanged: !!input.clientSecret } });
  }

  async remove(actorId: string, id: string) {
    await this.db.delete(environments).where(eq(environments.id, id));
    await this.audit.record({ actorId, action: "environment.deleted", target: id });
  }

  /** Builds a client with the decrypted secret. Callers must not log or return it. */
  async clientFor(id: string): Promise<SfccClient> {
    const [env] = await this.db.select().from(environments).where(eq(environments.id, id));
    if (!env) throw new NotFoundException();
    if (!env.clientId || !env.credentialsSecretId) throw new BadRequestException("Client id and secret are required");
    const [blob] = await this.db.select().from(secretBlobs).where(eq(secretBlobs.id, env.credentialsSecretId));
    const clientSecret = decryptSecret(blob as SecretBlob, this.keyring, aad(id));
    return new SfccClient({ shortCode: env.shortCode, organizationId: env.organizationId, clientId: env.clientId, clientSecret, write: env.writable, fetchImpl: this.fetchImpl });
  }

  async test(actorId: string, id: string) {
    let ok = false;
    let message: string;
    try {
      const client = await this.clientFor(id);
      const [site] = await this.db.select({ sfccSiteId: sites.sfccSiteId }).from(sites).limit(1);
      if (site) {
        const { customPreferences } = await client.ping(site.sfccSiteId);
        message = `Connected. ${customPreferences} custom preference(s) on ${site.sfccSiteId}.`;
      } else {
        await client.accessToken();
        message = "Authenticated. Add or import a site to also check reading values.";
      }
      ok = true;
    } catch (e) {
      message = e instanceof SfccError
        ? (e.status === 401 || e.status === 400 ? "Authentication failed: check the client ID and secret, the instance role (Salesforce Commerce API) and the allowed scopes (sfcc.preferences, or sfcc.preferences.rw to write)." :
           e.status === 403 ? "Authenticated, but this client may not read preferences on this instance: check its role and scopes." :
           e.status === 404 ? "Not found: check the short code, the organization ID and the site." : e.message)
        : (e as Error).message === "fetch failed" ? "Could not reach the API: check the short code and network access from this server." : (e as Error).message;
    }
    await this.db.update(environments).set({ lastTestAt: new Date(), lastTestOk: ok, lastTestMessage: message }).where(eq(environments.id, id));
    await this.audit.record({ actorId, action: "environment.tested", target: id, details: { ok } });
    return { ok, message };
  }
}
