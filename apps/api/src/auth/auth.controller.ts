import { Body, Controller, Post } from '@nestjs/common';

import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthService } from './auth.service';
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
  async signup(@Body() input: SignupDto) {
    return { success: true, data: await this.authService.signup(input) };
  }

  @Post('login')
  async login(@Body() input: LoginDto) {
    return { success: true, data: await this.authService.login(input) };
  }

  @Post('google')
  async google(@Body() input: GoogleLoginDto) {
    return {
      success: true,
      data: await this.authService.googleLogin(input.idToken, input.password),
    };
  }

  @Post('refresh')
  async refresh(@Body() input: RefreshTokenDto) {
    return { success: true, data: await this.authService.refresh(input.refreshToken) };
  }

  @Post('forgot-password')
  async forgotPassword(@Body() input: ForgotPasswordDto) {
    return { success: true, data: await this.authService.requestPasswordReset(input.email) };
  }

  @Post('reset-password')
  async resetPassword(@Body() input: ResetPasswordDto) {
    return { success: true, data: await this.authService.resetPassword(input) };
  }
}
