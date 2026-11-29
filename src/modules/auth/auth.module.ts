import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthRepository } from './auth.repository';
import { TokenService } from './token.service';
import { TwoFactorService } from './two-factor.service';
import { Clock } from '../../common/clock';
import { IdGenerator } from '../../common/id.generator';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthRepository,
    TokenService,
    TwoFactorService,
    Clock,
    IdGenerator,
  ],
  exports: [AuthService, TokenService, TwoFactorService, AuthRepository],
})
export class AuthModule {}

