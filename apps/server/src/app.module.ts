import { SitesController } from "./sites/sites.controller";
import { SitesService } from "./sites/sites.service";
import { ImportController } from "./import/import.controller";
import { ImportService } from "./import/import.service";
import { Module } from "@nestjs/common";
import { CryptoModule } from "./crypto/crypto.module";
import { DatabaseModule } from "./db/database.module";
import { HealthController } from "./health/health.controller";
import { AuditService } from "./audit/audit.service";
import { AuthService } from "./auth/auth.service";
import { AuthController } from "./auth/auth.controller";
import { AccountController } from "./auth/account.controller";
import { TwoFactorService } from "./auth/two-factor.service";
import { PermissionsService } from "./permissions/permissions.service";
import { ChangesetsService } from "./changesets/changesets.service";
import { ChangesetsController } from "./changesets/changesets.controller";
import { SuggestionsService } from "./changesets/suggestions.service";
import { ChangesetRecordService } from "./changesets/changeset-record.service";
import { CopyInstanceService } from "./changesets/copy-instance.service";
import { ValuesService } from "./values/values.service";
import { CatalogController } from "./catalog/catalog.controller";
import { BackupService } from "./backup/backup.service";
import { BackupController } from "./backup/backup.controller";
import { DemoService } from "./demo/demo.service";
import { SessionGuard } from "./common/http";
import { AdminService } from "./admin/admin.service";
import { AdminController } from "./admin/admin.controller";
import { EnvironmentsService } from "./environments/environments.service";
import { EnvironmentsController } from "./environments/environments.controller";
import { ExportService } from "./export/export.service";
import { ExportController } from "./export/export.controller";
import { SchedulerService } from "./changesets/scheduler.service";
import { LiveService } from "./live/live.service";
import { OidcService } from "./auth/oidc.service";
import { SsoController } from "./auth/sso.controller";
import { DriftController } from "./drift/drift.controller";
import { DriftService } from "./drift/drift.service";
import { SfccPublishController } from "./publish/sfcc-publish.controller";
import { SfccPublishService } from "./publish/sfcc-publish.service";
import { ApiTokensController } from "./tokens/api-tokens.controller";
import { ApiTokensService } from "./tokens/api-tokens.service";
import { McpController } from "./mcp/mcp.controller";
import { ArcanaTools } from "./mcp/tools";
import { AssistantSettingsController } from "./assistant/assistant-settings.controller";
import { AssistantSettingsService } from "./assistant/assistant-settings.service";
import { AssistantController } from "./assistant/assistant.controller";
import { AssistantService } from "./assistant/assistant.service";
import { RestoreService } from "./restore/restore.service";
import { RestoreController } from "./restore/restore.controller";
import { WebhooksController } from "./webhooks/webhooks.controller";
import { WebhooksService } from "./webhooks/webhooks.service";
import { InboundWebhooksAdminController, InboundWebhooksController } from "./webhooks/inbound.controller";
import { InboundWebhooksService } from "./webhooks/inbound.service";

@Module({
  imports: [CryptoModule, DatabaseModule],
  controllers: [HealthController, AuthController, AccountController, CatalogController, ChangesetsController, BackupController, AdminController, EnvironmentsController, ExportController, SitesController, ImportController, RestoreController, SsoController, DriftController, SfccPublishController, ApiTokensController, McpController, AssistantSettingsController, AssistantController, WebhooksController, InboundWebhooksAdminController, InboundWebhooksController],
  providers: [
    AuditService, AuthService, PermissionsService, TwoFactorService, ChangesetsService, SuggestionsService, ChangesetRecordService, CopyInstanceService, ValuesService,
    BackupService, DemoService, SessionGuard, AdminService, EnvironmentsService, ExportService, SchedulerService, SitesService, ImportService, LiveService, OidcService, RestoreService, DriftService, SfccPublishService, ApiTokensService, ArcanaTools, AssistantSettingsService, AssistantService, WebhooksService, InboundWebhooksService,
  ],
})
export class AppModule {}