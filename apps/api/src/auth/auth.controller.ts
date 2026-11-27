import { Body, Controller, Post } from '@nestjs/common';

import { AuthService } from './auth.service';
import {
  ForgotPasswordDto,
  LoginDto,
  RefreshTokenDto,
  ResetPasswordDto,
  SignupDto,
} from '../users/users.dto';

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
