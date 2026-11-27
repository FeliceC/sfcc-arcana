import { Module } from "@nestjs/common";
import { CryptoModule } from "./crypto/crypto.module";
import { DatabaseModule } from "./db/database.module";
import { SfccModule } from "./sfcc/sfcc.module";
import { HealthController } from "./health/health.controller";
import { AuditService } from "./audit/audit.service";
import { AuthService } from "./auth/auth.service";
import { AuthController } from "./auth/auth.controller";
import { PermissionsService } from "./permissions/permissions.service";
import { ChangesetsService } from "./changesets/changesets.service";
import { ChangesetsController } from "./changesets/changesets.controller";
import { ValuesService } from "./values/values.service";
import { CatalogController } from "./catalog/catalog.controller";
import { BackupService } from "./backup/backup.service";
import { BackupController } from "./backup/backup.controller";
import { DemoService } from "./demo/demo.service";
import { SessionGuard } from "./common/http";
import { AdminService } from "./admin/admin.service";
import { AdminController } from "./admin/admin.controller";

@Module({
  imports: [CryptoModule, DatabaseModule, SfccModule],
  controllers: [HealthController, AuthController, CatalogController, ChangesetsController, BackupController, AdminController],
  providers: [
    AuditService, AuthService, PermissionsService, ChangesetsService, ValuesService,
    BackupService, DemoService, SessionGuard, AdminService,
  ],
})
export class AppModule {}
