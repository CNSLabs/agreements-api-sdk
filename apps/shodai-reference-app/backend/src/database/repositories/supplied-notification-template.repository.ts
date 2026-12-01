import { Injectable } from '@nestjs/common';
import { MongoCollectionsService } from '../mongo-collections.service';
import { StandaloneRepository } from '../standalone.repository';

export type SuppliedNotificationTemplateRecord = {
  agreementId: string;
  template: Record<string, any>;
  createdAt: string;
};

/**
 * Notification rules supplied with one agreement, for a draft that was not
 * created from the catalog.
 *
 * They are kept apart from the agreement record on purpose: every agreement
 * route returns that record whole. These rules are read by the deployment
 * path, and by the one route that shows an agreement's rules to those who may
 * read the agreement.
 */
@Injectable()
export class SuppliedNotificationTemplateRepository extends StandaloneRepository<SuppliedNotificationTemplateRecord> {
  constructor(mongo: MongoCollectionsService) {
    super(mongo, 'supplied_notification_templates');
  }

  findByAgreementId(agreementId: string): Promise<SuppliedNotificationTemplateRecord | null> {
    return this.findOne({ agreementId });
  }

  deleteByAgreementId(agreementId: string): Promise<number> {
    return this.deleteOne({ agreementId });
  }
}
