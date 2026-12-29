import { Body, Controller, HttpCode, Ip, Post } from '@nestjs/common';

import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthService } from './auth.service';
import { CalledFrom, type Caller } from './caller';
import {
  ForgotPasswordDto,
  LoginDto,
  RefreshTokenDto,
  ResetPasswordDto,
  SignupDto,
} from '../users/users.dto';

class GoogleLoginDto {
  @IsString()
  @MinLength(20)
  @MaxLength(8192)
  idToken!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password?: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('signup')
  async signup(@Body() input: SignupDto, @CalledFrom() caller: Caller) {
    return { success: true, data: await this.authService.signup(input, caller) };
  }

  @Post('login')
  async login(@Body() input: LoginDto, @CalledFrom() caller: Caller) {
    return { success: true, data: await this.authService.login(input, caller) };
  }

  @Post('google')
  async google(@Body() input: GoogleLoginDto, @CalledFrom() caller: Caller) {
    return {
      success: true,
      data: await this.authService.googleLogin(input.idToken, input.password, caller),
    };
  }

  @Post('refresh')
  async refresh(@Body() input: RefreshTokenDto, @CalledFrom() caller: Caller) {
    return { success: true, data: await this.authService.refresh(input.refreshToken, caller) };
  }

  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(@Body() input: ForgotPasswordDto, @Ip() ip?: string) {
    return { success: true, data: await this.authService.requestPasswordReset(input.email, ip) };
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Body() input: ResetPasswordDto, @Ip() ip?: string) {
    return { success: true, data: await this.authService.resetPassword(input, ip) };
  }
}
