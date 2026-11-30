import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DraftAgreementsModule } from '../agreements/draft-agreements.module';
import { SuppliedDraftsAdminController } from '../agreements/supplied-drafts-admin.controller';
import { TemplateAccessAdminController } from '../templates/template-access-admin.controller';
import { TemplateAccessModule } from '../templates/template-access.module';

@Module({
  imports: [AuthModule, TemplateAccessModule, DraftAgreementsModule],
  controllers: [TemplateAccessAdminController, SuppliedDraftsAdminController],
})
export class AdminModule {}
