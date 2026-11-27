export type TokenKind = 'access' | 'refresh';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  kind: TokenKind;
  iat?: number;
  exp?: number;
}

export interface AuthenticatedRequestUser {
  id: string;
  email: string;
}
