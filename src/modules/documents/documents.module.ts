import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { MailService } from '../../infra/mail/mail.service';

@Module({
  controllers: [DocumentsController],
  providers: [DocumentsService, MailService],
  exports: [DocumentsService],
})
export class DocumentsModule {}

