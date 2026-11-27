import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { count } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { approvalPolicies, grants, preferenceDefinitions, roles, sites, userRoles, users } from "../db/schema";
import { hashPassword } from "../auth/password";

/**
 * ARCANA_DEMO=true seeds example sites and preference definitions so the UI
 * can be tried without an SFCC sandbox. Values are entered through the UI.
 * Nothing here talks to SFCC.
 */
export const DEMO_REVIEWER = { email: "reviewer@demo.local", password: "demo-reviewer-pass" };

@Injectable()
export class DemoService implements OnApplicationBootstrap {
  constructor(@Inject(DB) private readonly db: Database) {}

  async onApplicationBootstrap() {
    if (process.env.ARCANA_DEMO !== "true") return;
    const [row] = await this.db.select({ n: count() }).from(sites);
    if ((row?.n ?? 0) > 0) return;
    await this.seed();
    new Logger("Demo").warn(
      `Demo data seeded (ARCANA_DEMO=true). Not real SFCC values. Demo reviewer: ${DEMO_REVIEWER.email} / ${DEMO_REVIEWER.password}`,
    );
  }

  async seed() {
    await this.db.insert(sites).values([
      { sfccSiteId: "RefArch", name: "RefArch" },
      { sfccSiteId: "RefArchGlobal", name: "RefArch Global" },
    ]);
    const d = (attributeId: string, groupId: string, valueType: string, extra: Partial<typeof preferenceDefinitions.$inferInsert> = {}) =>
      ({ attributeId, groupId, valueType, sourceHash: "demo", ...extra });
    await this.db.insert(preferenceDefinitions).values([
      d("enableApplePay", "Checkout", "boolean"),
      d("freeShippingThreshold", "Checkout", "double"),
      d("checkoutMode", "Checkout", "enum_of_string", { enumValues: ["single-page", "multi-step"] }),
      d("paymentGatewayApiKey", "Payments", "password", { isSecret: true }),
      d("paymentGatewayEndpoint", "Payments", "string"),
      d("enabledCountries", "Localization", "set_of_string"),
      d("homepageBannerHtml", "Content", "html", { localizable: true }),
      d("searchResultsPerPage", "Search", "int"),
    ]);
    // A second person, so the approval flow can be tried alone. Demo mode only.
    const [reviewer] = await this.db.insert(users).values({
      email: DEMO_REVIEWER.email, displayName: "Demo reviewer", passwordHash: await hashPassword(DEMO_REVIEWER.password),
    }).returning();
    const [role] = await this.db.insert(roles).values({ name: "reviewer", description: "Approve and publish" }).returning();
    await this.db.insert(userRoles).values({ userId: reviewer!.id, roleId: role!.id });
    await this.db.insert(grants).values([
      { roleId: role!.id, action: "approve" }, { roleId: role!.id, action: "publish" }, { roleId: role!.id, action: "read" },
    ]);
    await this.db.insert(approvalPolicies).values([
      { instanceType: "development", requiredApprovals: 0, allowSelfApproval: true },
      { instanceType: "staging", requiredApprovals: 1, allowSelfApproval: true },
      { instanceType: "production", requiredApprovals: 1, allowSelfApproval: false },
    ]);
  }
}
