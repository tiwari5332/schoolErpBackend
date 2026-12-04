import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { IdGenerator } from '../../common/id.generator';

@Module({
  controllers: [AiController],
  providers: [AiService, IdGenerator],
  exports: [AiService],
})
export class AiModule {}
