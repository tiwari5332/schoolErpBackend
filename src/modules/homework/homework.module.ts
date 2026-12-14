import { Module } from '@nestjs/common';
import { HomeworkController } from './homework.controller';
import { HomeworkService } from './homework.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';

@Module({
  controllers: [HomeworkController],
  providers: [HomeworkService, IdGenerator, Clock],
  exports: [HomeworkService],
})
export class HomeworkModule {}
