import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ServiceAuthGuard } from '../auth/service-auth.guard';
import { DraftAgreementsService } from './draft-agreements.service';

/**
 * Creates a draft from a supplied agreement. Behind the service token, like
 * the other admin routes: whoever holds it decides which agreements exist
 * outside the catalog.
 */
@Controller('agreements-api/agreements/admin/supplied-drafts')
@UseGuards(ServiceAuthGuard)
export class SuppliedDraftsAdminController {
  constructor(private readonly drafts: DraftAgreementsService) {}

  @Post()
  create(@Body() body: unknown) {
    return this.drafts.createSuppliedDraft(body);
  }
}
