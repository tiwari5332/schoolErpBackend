import { Module } from '@nestjs/common';
import { PtmController } from './ptm.controller';
import { PtmService } from './ptm.service';
import { IdGenerator } from '../../common/id.generator';

@Module({
  controllers: [PtmController],
  providers: [PtmService, IdGenerator],
  exports: [PtmService],
})
export class PtmModule {}
