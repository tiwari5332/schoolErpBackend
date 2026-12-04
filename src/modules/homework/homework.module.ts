import { Module } from '@nestjs/common';
import { HomeworkController } from './homework.controller';
import { HomeworkService } from './homework.service';
import { IdGenerator } from '../../common/id.generator';

@Module({
  controllers: [HomeworkController],
  providers: [HomeworkService, IdGenerator],
  exports: [HomeworkService],
})
export class HomeworkModule {}
